import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Plus, Sparkles, Loader2, CheckSquare, StickyNote, FolderKanban, X, ArrowUp, Calendar, Flag, Folder } from "lucide-react";
import { toast } from "sonner";
import ReactMarkdown from "react-markdown";

import { supabase } from "@/integrations/supabase/client";
import { fetchProjects } from "@/lib/api/projects";
import { deleteNote } from "@/lib/api/notes";
import { deleteTask } from "@/lib/api/tasks";
import { deleteProject } from "@/lib/api/projects";
import { createEntityLink } from "@/lib/api/links";

import { parseTaskInput } from "@/lib/parseTaskInput";
import { getHintPhrases } from "@/lib/captureHints";
import { useQuickCreate, type QuickCreateDraft, type QuickCreateOptions } from "@/hooks/useQuickCreate";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MicButton } from "@/components/ui/mic-button";
import { useSpeechToText } from "@/hooks/useSpeechToText";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { format, addDays, isToday, isTomorrow, parseISO } from "date-fns";
import { ptBR } from "date-fns/locale";

type Kind = "task" | "note" | "project";

interface Draft {
  kind: Kind;
  title: string;
  reason?: string | null;
  due_date?: string | null;
  due_time?: string | null;
  status?: string | null;
  priority?: string | null;
  recurrence_rule?: string | null;
  recurrence_days?: number[] | null;
  project_id?: string | null;
  tags?: string[];
  content?: string | null;
  note_format?: string | null;
  description?: string | null;
  subtasks?: { title: string }[] | null;
  linked_to_index?: number | null;
  tasks_initial?: { title: string; due_date?: string | null; priority?: string | null }[] | null;
}

const NOTE_FORMAT_LABEL: Record<string, string> = {
  reuniao: "reunião",
  ideia: "ideia",
  referencia: "referência",
  lista: "lista",
  aprendizado: "aprendizado",
  diario: "diário",
  livre: "livre",
};


function priorityColor(p?: string | null) {
  switch (p) {
    case "urgent": return "bg-destructive/15 text-destructive border-destructive/30";
    case "high": return "bg-warning/15 text-warning border-warning/30";
    case "medium": return "bg-info/15 text-info border-info/30";
    case "low": return "bg-muted text-muted-foreground border-border";
    default: return "bg-muted text-muted-foreground border-border";
  }
}

function priorityLabel(p?: string | null) {
  return { urgent: "urgente", high: "alta", medium: "média", low: "baixa", none: "sem prioridade" }[p || "none"] || p || "—";
}

function dateLabel(d?: string | null, t?: string | null) {
  if (!d) return null;
  try {
    const dt = parseISO(d);
    let base = format(dt, "EEE d 'de' MMM", { locale: ptBR });
    if (isToday(dt)) base = "hoje";
    else if (isTomorrow(dt)) base = "amanhã";
    if (t) base += ` ${t.slice(0, 5)}`;
    return base;
  } catch {
    return d;
  }
}

function kindIcon(k: Kind) {
  if (k === "task") return <CheckSquare className="h-4 w-4" />;
  if (k === "note") return <StickyNote className="h-4 w-4" />;
  return <FolderKanban className="h-4 w-4" />;
}

function kindLabel(k: Kind) {
  return k === "task" ? "Tarefa" : k === "note" ? "Nota" : "Projeto";
}

interface CaixaProps {
  externalOpen?: boolean;
  onExternalOpenChange?: (open: boolean) => void;
  captureRequest?: { id: number; text: string } | null;
}

export function Caixa({ externalOpen, onExternalOpenChange, captureRequest }: CaixaProps) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = externalOpen ?? internalOpen;
  const setOpen = useCallback((v: boolean) => {
    setInternalOpen(v);
    onExternalOpenChange?.(v);
  }, [onExternalOpenChange]);

  const [text, setText] = useState("");
  const [thinking, setThinking] = useState(false);
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => fetchProjects(),
  });

  const opts: QuickCreateOptions = {
    projects: projects.map((p) => ({ id: p.id, title: p.title })),
  };

  const { createAsync, isPending } = useQuickCreate(opts);

  const speech = useSpeechToText({
    onFinal: (chunk) => {
      setText((prev) => (prev.trim() ? `${prev.replace(/\s+$/, "")} ${chunk}` : chunk));
      setDrafts(null);
    },
  });

  useEffect(() => {
    if (open) {
      const timer = setTimeout(() => textareaRef.current?.focus(), 50);
      return () => clearTimeout(timer);
    }
    speech.stop();
    const timer = setTimeout(() => {
      setText("");
      setDrafts(null);
      setThinking(false);
    }, 200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // ---------------- Fallback local instantâneo ----------------
  const makeLocalDraft = useCallback((value: string): Draft | null => {
    if (!value.trim()) return null;
    const projList = projects.map((p) => ({ id: p.id, title: p.title }));
    const parsed = parseTaskInput(value, projList);
    return {
      kind: "task",
      title: parsed.title,
      due_date: parsed.due_date,
      due_time: parsed.due_time,
      status: parsed.status,
      priority: parsed.priority,
      recurrence_rule: parsed.recurrence_rule,
      recurrence_days: parsed.recurrence_days,
      project_id: parsed.project_match?.id ?? null,
      tags: parsed.tags,
    };
  }, [projects]);

  const localDraft = useMemo(() => makeLocalDraft(text), [makeLocalDraft, text]);

  // ---------------- Chamada à IA ----------------
  const analyze = useCallback(async (textOverride?: string) => {
    const t = (textOverride ?? text).trim();
    if (!t) return;
    setThinking(true);
    setDrafts(null);
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const today = format(new Date(), "yyyy-MM-dd");
      const { data, error } = await supabase.functions.invoke("capture", {
        body: {
          text: t,
          today,
          now: new Date().toISOString(),
          timezone: tz,
          projects: projects.slice(0, 50).map((p) => ({ id: p.id, title: p.title })),
          hints: getHintPhrases(),
        },
      });
      if (error) throw error;
      const result = data as { drafts?: Draft[]; error?: string };
      if (result?.error || !result?.drafts?.length) {
        const fallback = makeLocalDraft(t);
        if (fallback) {
          setDrafts([fallback]);
          toast.info("IA indisponível — usei o modo rápido.");
        } else {
          toast.error("Não consegui interpretar. Tente reescrever.");
        }
      } else {
        setDrafts(result.drafts);
      }
    } catch (e) {
      console.error("capture invoke error", e);
      const fallback = makeLocalDraft(t);
      if (fallback) {
        setDrafts([fallback]);
        toast.info("IA indisponível — usei o modo rápido.");
      } else {
        toast.error("Falha ao chamar a IA.");
      }
    } finally {
      setThinking(false);
    }
  }, [makeLocalDraft, projects, text]);

  const analyzeRef = useRef(analyze);
  useEffect(() => {
    analyzeRef.current = analyze;
  }, [analyze]);

  const lastCaptureRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!open || !captureRequest || lastCaptureRequest.current === captureRequest.id) return;
    lastCaptureRequest.current = captureRequest.id;
    setText(captureRequest.text);
    setDrafts(null);
    if (!captureRequest.text.trim()) return;
    const timer = setTimeout(() => void analyzeRef.current(captureRequest.text), 0);
    return () => clearTimeout(timer);
  }, [captureRequest, open]);

  // ---------------- Criação + Desfazer ----------------
  async function createOne(d: Draft): Promise<{ kind: Kind; id: string }> {
    const draft: QuickCreateDraft = {
      kind: d.kind,
      title: d.title,
      due_date: d.due_date,
      due_time: d.due_time,
      status: d.status,
      priority: d.priority,
      recurrence_rule: d.recurrence_rule,
      recurrence_days: d.recurrence_days,
      project_id: d.project_id,
      tags: d.tags,
      content: d.content,
      description: d.description,
      subtasks: d.subtasks,
      tasks_initial: d.tasks_initial,
    };
    const result = await createAsync(draft);
    return { kind: result.kind, id: result.id };
  }


  async function deleteCreated(items: { kind: Kind; id: string }[]) {
    for (const it of items) {
      try {
        if (it.kind === "task") await deleteTask(it.id);
        else if (it.kind === "note") await deleteNote(it.id);
        else await deleteProject(it.id);
      } catch (e) { console.warn("undo failed", e); }
    }
    qc.invalidateQueries({ queryKey: ["tasks"] });
    qc.invalidateQueries({ queryKey: ["notes"] });
    qc.invalidateQueries({ queryKey: ["projects"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
  }

  async function acceptAll() {
    if (!drafts?.length) return;
    const created: { kind: Kind; id: string }[] = [];
    try {
      for (const d of drafts) {
        const c = await createOne(d);
        created.push(c);
      }

      // Liga tarefas à nota do mesmo texto (quando a IA indicou o vínculo)
      for (let i = 0; i < drafts.length; i++) {
        const d = drafts[i];
        const idx = d.linked_to_index;
        if (d.kind !== "task" || idx == null) continue;
        const source = created[i];
        const target = created[idx];
        if (!source || !target || target.kind !== "note") continue;
        try {
          await createEntityLink({
            source_type: "task",
            source_id: source.id,
            target_type: "note",
            target_id: target.id,
          });
        } catch (e) {
          console.warn("link task->note failed", e);
        }
      }
      qc.invalidateQueries({ queryKey: ["entity_links"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });

      const label = created.length === 1
        ? `${kindLabel(created[0].kind)} criada`
        : `${created.length} itens criados`;
      toast.success(label, {
        duration: 10000,
        action: {
          label: "Desfazer",
          onClick: () => {
            deleteCreated(created);
            toast.success("Desfeito.");
          },
        },
      });
      setOpen(false);
      // Navega se for um único item
      if (created.length === 1) {
        const c = created[0];
        const path = c.kind === "task" ? `/tasks/${c.id}` : c.kind === "note" ? `/notes/${c.id}` : `/projects/${c.id}`;
        setTimeout(() => navigate(path), 80);
      }
    } catch (e) {
      console.error("create error", e);
      toast.error("Falha ao criar.");
    }
  }

  function updateDraft(idx: number, patch: Partial<Draft>) {
    setDrafts((prev) => prev?.map((d, i) => i === idx ? { ...d, ...patch } : d) || null);
  }

  /** Alterna nota ↔ tarefa mantendo o texto escrito. */
  function toggleKind(idx: number) {
    setDrafts((prev) =>
      prev?.map((d, i) => {
        if (i !== idx) return d;
        if (d.kind === "note") {
          return { ...d, kind: "task" as Kind, description: d.content ?? null, content: null, status: d.status || "todo", priority: d.priority || "none", linked_to_index: null };
        }
        if (d.kind === "task") {
          return { ...d, kind: "note" as Kind, content: d.description ?? null, description: null, note_format: d.note_format || "livre", linked_to_index: null };
        }
        return d;
      }) || null
    );
  }

  function removeDraft(idx: number) {
    setDrafts((prev) => {
      const next = prev?.filter((_, i) => i !== idx) || [];
      return next.length ? next : null;
    });
  }


  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (drafts) acceptAll(); else analyze();
    } else if (e.key === "Enter" && !e.shiftKey && !drafts) {
      e.preventDefault();
      analyze();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (drafts) setDrafts(null); else setOpen(false);
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="sm:max-w-lg p-0 gap-0 overflow-hidden"
          onPointerDownOutside={(e) => { if (isPending || thinking) e.preventDefault(); }}
          onInteractOutside={(e) => { if (isPending || thinking) e.preventDefault(); }}
        >
          <DialogHeader className="px-5 pt-5 pb-3">
            <DialogTitle className="flex items-center gap-2 text-base font-medium">
              <Sparkles className="h-4 w-4 text-primary" />
              O que está na sua cabeça?
            </DialogTitle>
          </DialogHeader>

          <div className="px-5 pb-3">
            <div className="flex items-start gap-2">
              <Textarea
                ref={textareaRef}
                placeholder='Ex: "ligar pro contador amanhã sobre o DAS"'
                value={text}
                onChange={(e) => { setText(e.target.value); if (drafts) setDrafts(null); }}
                onKeyDown={onKeyDown}
                rows={3}
                className="resize-none text-base min-h-[88px] focus-visible:ring-1"
                disabled={isPending}
              />
              {speech.isSupported && (
                <MicButton
                  listening={speech.isListening}
                  onClick={speech.toggle}
                  disabled={isPending}
                />
              )}
            </div>
            {speech.isListening && (
              <p className="mt-1.5 text-[11px] text-destructive flex items-center gap-1.5">
                ouvindo…
                {speech.interim && <span className="text-muted-foreground italic truncate">{speech.interim}</span>}
              </p>
            )}
            <p className="mt-2 text-[11px] text-muted-foreground">
              Enter para analisar · ⌘/Ctrl+Enter para criar direto · Esc para fechar
            </p>
          </div>

          {/* Resultado */}
          {drafts && drafts.length > 0 && (
            <div className="border-t border-border/60 bg-muted/20 px-5 py-3 max-h-[40vh] overflow-y-auto space-y-2">
              <div className="text-xs text-muted-foreground mb-1">
                {drafts.length === 1 ? "Vou criar:" : `Vou criar ${drafts.length} itens:`}
              </div>
              {drafts.map((d, idx) => (
                <DraftRow
                  key={idx}
                  draft={d}
                  projects={projects}
                  onChange={(patch) => updateDraft(idx, patch)}
                  onToggleKind={() => toggleKind(idx)}
                  onRemove={() => removeDraft(idx)}
                />
              ))}

            </div>
          )}

          {/* Footer */}
          <div className="border-t border-border/60 px-5 py-3 flex items-center justify-between gap-2 bg-background">
            <div className="text-xs text-muted-foreground">
              {thinking && (
                <span className="flex items-center gap-1.5">
                  <Loader2 className="h-3 w-3 animate-spin" /> Analisando…
                </span>
              )}
              {!thinking && !drafts && localDraft && (
                <span className="opacity-60">IA vai analisar ao apertar Enter</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {drafts ? (
                <>
                  <Button size="sm" variant="ghost" onClick={() => setDrafts(null)} disabled={isPending}>
                    Voltar
                  </Button>
                  <Button size="sm" onClick={acceptAll} disabled={isPending || drafts.length === 0} className="gap-1.5">
                    {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUp className="h-3.5 w-3.5 rotate-90" />}
                    {drafts.length === 1 ? "Criar" : "Criar tudo"}
                  </Button>
                </>
              ) : (
                <Button size="sm" onClick={() => analyze()} disabled={!text.trim() || thinking} className="gap-1.5">
                  <Sparkles className="h-3.5 w-3.5" />
                  Analisar
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Button
        size="icon"
        onClick={() => setOpen(true)}
        className="h-14 w-14 rounded-full shadow-lg transition-all duration-200 active:scale-[0.97]"
        aria-label="Abrir Caixa"
      >
        <Plus className="h-5 w-5" />
      </Button>
    </>
  );
}

// -------------------------------------------------------------
// DraftRow — uma linha com chips clicáveis
// -------------------------------------------------------------

interface DraftRowProps {
  draft: Draft;
  projects: { id: string; title: string }[];
  onChange: (patch: Partial<Draft>) => void;
  onToggleKind: () => void;
  onRemove: () => void;
}

function DraftRow({ draft, projects, onChange, onToggleKind, onRemove }: DraftRowProps) {
  const proj = projects.find((p) => p.id === draft.project_id);
  const [showFull, setShowFull] = useState(false);
  const canToggle = draft.kind !== "project";
  return (
    <div className="rounded-md border border-border/60 bg-card/60 p-2.5 group">
      <div className="flex items-start gap-2">
        <div className="mt-0.5 text-muted-foreground">{kindIcon(draft.kind)}</div>
        <div className="flex-1 min-w-0">
          <input
            value={draft.title}
            onChange={(e) => onChange({ title: e.target.value })}
            className="w-full bg-transparent text-sm font-medium outline-none focus:bg-background/40 rounded px-1 -mx-1"
          />
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={canToggle ? onToggleKind : undefined}
              disabled={!canToggle}
              title={draft.reason || undefined}
              className={`text-[10px] uppercase tracking-wide rounded px-1.5 py-0.5 border border-border/60 ${canToggle ? "hover:bg-muted text-muted-foreground" : "text-muted-foreground/70 border-transparent"}`}
            >
              {kindLabel(draft.kind)}
              {canToggle && (
                <span className="ml-1 normal-case opacity-60">
                  → {draft.kind === "task" ? "nota" : "tarefa"}
                </span>
              )}
            </button>
            {draft.kind === "note" && draft.note_format && (
              <Chip>{NOTE_FORMAT_LABEL[draft.note_format] || draft.note_format}</Chip>
            )}
            {draft.kind === "task" && (
              <>
                {dateLabel(draft.due_date, draft.due_time) && (
                  <Chip>
                    <Calendar className="h-3 w-3" />
                    {dateLabel(draft.due_date, draft.due_time)}
                  </Chip>
                )}
                {draft.priority && draft.priority !== "none" && (
                  <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] ${priorityColor(draft.priority)}`}>
                    <Flag className="h-3 w-3" />
                    {priorityLabel(draft.priority)}
                  </span>
                )}
                {draft.recurrence_rule && (
                  <Chip>↻ {draft.recurrence_rule.replace(/^every:/, "")}</Chip>
                )}
                {draft.subtasks?.length ? <Chip>{draft.subtasks.length} passos</Chip> : null}
                {draft.linked_to_index != null ? <Chip>ligada à nota</Chip> : null}
                {proj && (
                  <Chip>
                    <Folder className="h-3 w-3" />
                    {proj.title}
                  </Chip>
                )}
              </>
            )}
            {draft.kind === "project" && draft.tasks_initial?.length ? (
              <Chip>+{draft.tasks_initial.length} tarefas iniciais</Chip>
            ) : null}
            {draft.tags?.length ? (
              <Chip>#{draft.tags.slice(0, 3).join(" #")}</Chip>
            ) : null}
          </div>

          {draft.kind === "note" && draft.content && (
            <div className="mt-2 rounded border border-border/50 bg-background/50 px-2 py-1.5">
              <div
                className={`prose prose-sm dark:prose-invert max-w-none text-[12px] prose-headings:text-[12px] prose-headings:font-semibold prose-p:my-1 prose-ul:my-1 prose-li:my-0 ${showFull ? "" : "max-h-24 overflow-hidden"}`}
              >
                <ReactMarkdown>{draft.content}</ReactMarkdown>
              </div>
              {draft.content.length > 160 && (
                <button
                  type="button"
                  onClick={() => setShowFull((v) => !v)}
                  className="mt-1 text-[10px] text-muted-foreground hover:text-foreground"
                >
                  {showFull ? "ver menos" : "ver formatação completa"}
                </button>
              )}
            </div>
          )}
          {draft.kind === "task" && draft.description && (
            <p className="mt-1.5 text-[11px] text-muted-foreground line-clamp-2 whitespace-pre-wrap">
              {draft.description}
            </p>
          )}
          {draft.kind === "project" && draft.description && (
            <p className="mt-1.5 text-[11px] text-muted-foreground line-clamp-2">
              {draft.description}
            </p>
          )}
        </div>
        <button
          onClick={onRemove}
          className="opacity-0 group-hover:opacity-100 transition rounded p-1 hover:bg-muted text-muted-foreground"
          aria-label="Descartar"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}


function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-background/40 px-2 py-0.5 text-[10px] text-muted-foreground">
      {children}
    </span>
  );
}
