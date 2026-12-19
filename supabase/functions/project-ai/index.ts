import { normalizeDate } from '../_shared/validation.ts';
// Edge function: project AI tools (summary, milestones, status suggestion)
import { authenticatedClient, readBody, corsHeaders, safeError, z } from '../_shared/http.ts';
import { chat, gatewayFailure, type ChatFields } from '../_shared/gateway.ts';


interface TaskLite { title: string; status: string; due_date?: string | null }
interface NoteLite { title: string }
interface ProjectLite {
  title: string;
  description?: string | null;
  status: string;
  start_date?: string | null;
  target_date?: string | null;
  updated_at?: string | null;
}

interface ReqBody {
  type: "summary" | "milestones" | "status";
  project: ProjectLite;
  tasks?: TaskLite[];
  notes?: NoteLite[];
  today?: string;
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    await authenticatedClient(req);
    const body = await readBody(req, z.object({
      type: z.enum(['summary','milestones','status']),
      project: z.object({ title: z.string().max(200), description: z.string().max(8000).nullable().optional(), status: z.string().max(30), start_date: z.string().max(10).nullable().optional(), target_date: z.string().max(10).nullable().optional(), updated_at: z.string().max(40).nullable().optional() }),
      tasks: z.array(z.object({ title: z.string().max(200), status: z.string().max(30), due_date: z.string().max(10).nullable().optional() })).max(100).optional(),
      notes: z.array(z.object({ title: z.string().max(200) })).max(50).optional(), today: z.string().max(10).optional(),
    }));

    const today = normalizeDate(body.today) || new Date().toISOString().slice(0, 10);
    const tasks = (body.tasks || []).slice(0, 100);
    const notes = (body.notes || []).slice(0, 50);

    const ctx = [
      `Projeto: ${body.project.title}`,
      `Status atual: ${body.project.status}`,
      body.project.start_date ? `Início: ${body.project.start_date}` : null,
      body.project.target_date ? `Alvo: ${body.project.target_date}` : null,
      body.project.updated_at ? `Última atualização: ${body.project.updated_at}` : null,
      body.project.description ? `Descrição:\n${body.project.description.slice(0, 2000)}` : null,
      tasks.length
        ? `Tarefas (${tasks.length}):\n${tasks.map((t) => `- [${t.status}] ${t.title}${t.due_date ? ` (due ${t.due_date})` : ""}`).join("\n")}`
        : "Sem tarefas vinculadas.",
      notes.length ? `Notas (${notes.length}):\n${notes.map((n) => `- ${n.title}`).join("\n")}` : null,
      `Hoje: ${today}`,
    ].filter(Boolean).join("\n\n");

    let payload: ChatFields;

    if (body.type === "summary") {
      payload = {
        messages: [
          { role: "system", content: "Você é um PM. Escreva em português, 3-5 linhas, tom executivo, factual. Sem markdown pesado. Inclua: progresso, foco atual, riscos/bloqueios se houver." },
          { role: "user", content: ctx },
        ],
      };
    } else if (body.type === "milestones") {
      payload = {
        messages: [
          { role: "system", content: "Você quebra projetos em milestones e tarefas acionáveis em português. Gere 3 a 6 milestones, cada um com 2 a 5 tarefas curtas e claras. Use o contexto fornecido." },
          { role: "user", content: ctx },
        ],
        tools: [{
          type: "function",
          function: {
            name: "propose_milestones",
            description: "Propõe milestones e tarefas.",
            parameters: {
              type: "object",
              properties: {
                milestones: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      title: { type: "string" },
                      tasks: { type: "array", items: { type: "string" } },
                    },
                    required: ["title", "tasks"],
                    additionalProperties: false,
                  },
                },
              },
              required: ["milestones"],
              additionalProperties: false,
            },
          },
        }],
        tool_choice: { type: "function", function: { name: "propose_milestones" } },
      };
    } else if (body.type === "status") {
      payload = {
        messages: [
          { role: "system", content: "Analise o projeto e sugira um status entre: active, paused, completed, archived. Responda chamando a tool." },
          { role: "user", content: ctx },
        ],
        tools: [{
          type: "function",
          function: {
            name: "suggest_status",
            description: "Sugere status do projeto.",
            parameters: {
              type: "object",
              properties: {
                suggested_status: { type: "string", enum: ["active", "paused", "completed", "archived"] },
                reason: { type: "string" },
              },
              required: ["suggested_status", "reason"],
              additionalProperties: false,
            },
          },
        }],
        tool_choice: { type: "function", function: { name: "suggest_status" } },
      };
    } else {
      return json({ error: "Invalid type" }, 400);
    }

    const data = await chat(payload);
    const msg = data.choices?.[0]?.message;

    if (body.type === "summary") {
      const text = (msg?.content || "").trim();
      return json({ summary: text });
    }

    const call = msg?.tool_calls?.[0];
    if (!call?.function?.arguments) return json({ error: "No tool call" }, 502);
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(call.function.arguments); }
    catch { return json({ error: "Invalid AI response" }, 502); }
    const resultSchema = body.type === 'milestones'
      ? z.object({ milestones: z.array(z.object({ title: z.string().min(1).max(200), tasks: z.array(z.string().min(1).max(200)).min(1).max(5) })).min(1).max(6) })
      : z.object({ suggested_status: z.enum(['active','paused','completed','archived']), reason: z.string().max(2000) });
    const validated = resultSchema.safeParse(parsed);
    if (!validated.success) return json({ error: 'Invalid AI response' }, 502);
    return json(validated.data);
  } catch (e) {
    return gatewayFailure(e) ?? safeError(e);
  }
});
