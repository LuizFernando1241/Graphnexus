import { captureSchema } from '../_shared/http.ts';
import { normalizeDate, normalizeRecurrence } from '../_shared/validation.ts';
// Edge function: parse a free-form task description into structured fields
// via the Lovable AI Gateway using tool calling.

import { authenticatedClient, readBody, corsHeaders, safeError, z } from '../_shared/http.ts';
import { chat, gatewayFailure, type ChatFields } from '../_shared/gateway.ts';


interface ProjectLite {
  id: string;
  title: string;
}

interface RequestBody {
  text: string;
  projects?: ProjectLite[];
  today?: string;
  timezone?: string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    await authenticatedClient(req);
    const body = await readBody(req, captureSchema.extend({ text: z.string().trim().min(1).max(1000) }));

    const today = normalizeDate(body.today) || new Date().toISOString().slice(0, 10);
    const tz = body.timezone || "America/Sao_Paulo";
    const projectList = (body.projects || [])
      .slice(0, 50)
      .map((p) => `- id="${p.id}" title="${p.title}"`)
      .join("\n");

    const systemPrompt = `Você extrai campos estruturados de uma tarefa em português brasileiro.
Hoje é ${today} (timezone ${tz}).
Projetos disponíveis (use o id exato se o usuário mencionar @nome ou citar claramente):
${projectList || "(nenhum)"}
Regras:
- title: limpo, sem datas/horas/prioridade/recorrência/tags/projeto/status.
- due_date: "YYYY-MM-DD" ou null.
- due_time: "HH:MM:SS" ou null.
- status: backlog | todo | in_progress | done. Padrão: se due_date <= hoje -> todo; futura -> backlog; sem data -> todo.
- priority: none | low | medium | high | urgent. Detecte sinônimos PT-BR e p1..p4.
- recurrence_rule: formato "every:N:UNIT" onde UNIT é day|week|month|custom_days, ou null.
- recurrence_days: array de inteiros 0-6 (0=Domingo..6=Sábado) quando rule é custom_days, senão null.
- project_id: id exato da lista, ou null.
- tags: array de strings (sem #), ou [].
Sempre responda chamando a tool extract_task.`;

    const tools: ChatFields["tools"] = [
      {
        type: "function",
        function: {
          name: "extract_task",
          description: "Retorna os campos estruturados da tarefa.",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string" },
              due_date: { type: ["string", "null"] },
              due_time: { type: ["string", "null"] },
              status: { type: "string", enum: ["backlog", "todo", "in_progress", "done"] },
              priority: { type: "string", enum: ["none", "low", "medium", "high", "urgent"] },
              recurrence_rule: { type: ["string", "null"] },
              recurrence_days: {
                type: ["array", "null"],
                items: { type: "integer", minimum: 0, maximum: 6 },
              },
              project_id: { type: ["string", "null"] },
              tags: { type: "array", items: { type: "string" } },
            },
            required: ["title", "status", "priority"],
            additionalProperties: false,
          },
        },
      },
    ];

    const json = await chat({
      messages: [{ role: "system", content: systemPrompt }, { role: "user", content: body.text }],
      tools, tool_choice: { type: "function", function: { name: "extract_task" } },
    });
    const call = json.choices?.[0]?.message?.tool_calls?.[0];
    if (!call?.function?.arguments) {
      return new Response(JSON.stringify({ error: "No tool call in response" }), {
        status: 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(call.function.arguments);
    } catch (e) {
      console.error("Failed to parse tool args");
      return new Response(JSON.stringify({ error: "Invalid AI response" }), {
        status: 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const parsedResult = z.object({
      title: z.string().trim().min(1).max(200),
      due_date: z.unknown().transform(normalizeDate), due_time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).nullable().optional().catch(null),
      status: z.enum(['backlog','todo','in_progress','done']).catch('todo'),
      priority: z.enum(['none','low','medium','high','urgent']).catch('none'),
      recurrence_rule: z.unknown().transform(normalizeRecurrence),
      recurrence_days: z.array(z.number().int().min(0).max(6)).max(7).nullable().optional().catch(null),
      project_id: z.string().uuid().nullable().optional().catch(null),
      tags: z.array(z.string().max(32)).max(8).optional().catch([]),
    }).safeParse(parsed);
    if (!parsedResult.success) return new Response(JSON.stringify({ error: 'Invalid AI response' }), { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    parsed = parsedResult.data;
    if (!body.projects?.some(p => p.id === parsed.project_id)) parsed.project_id = null;

    return new Response(JSON.stringify(parsed), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    return gatewayFailure(e) ?? safeError(e);
  }
});
