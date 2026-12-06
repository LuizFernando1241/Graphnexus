import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useOutletContext } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckSquare,
  Clock as ClockIcon,
  FolderKanban,
  Mic,
  Settings,
  Sparkles,
  StickyNote,
} from "lucide-react";
import { addDays, format, isBefore, isToday, startOfDay } from "date-fns";
import { ptBR } from "date-fns/locale";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { updateTask } from "@/lib/api/tasks";
import { useCompleteRecurringTask } from "@/hooks/useRecurrence";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { useProjects } from "@/hooks/useProjects";
import { usePendingSuggestionCount } from "@/hooks/useSuggestionCount";
import type { AppLayoutOutletContext } from "@/components/AppLayout";
import type { ProjectTree, Task } from "@/types/entities";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SwipeableItem } from "@/components/ui/SwipeableItem";
import { Textarea } from "@/components/ui/textarea";
import { WeeklyReview } from "@/components/WeeklyReview";
import { PageTransition } from "@/components/PageTransition";
import { DashboardSkeleton } from "@/components/ui/page-skeleton";

const DAY_NAMES = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return "Bom dia";
  if (hour < 18) return "Boa tarde";
  return "Boa noite";
}

async function fetchDashboardData() {
  const today = format(new Date(), "yyyy-MM-dd");
  const threeDaysFromNow = format(addDays(new Date(), 3), "yyyy-MM-dd");

  const [notesCount, tasksCount, projectsCount, recentNotes, overdueTasks, upcomingTasks, activityFeed] =
    await Promise.all([
      supabase.from("notes").select("id", { count: "exact", head: true }).eq("archived", false),
      supabase.from("tasks").select("id", { count: "exact", head: true }).eq("archived", false).neq("status", "cancelled"),
      supabase.from("projects").select("id", { count: "exact", head: true }).eq("archived", false),
      supabase.from("notes").select("id, title, emoji, color, updated_at").eq("archived", false).order("updated_at", { ascending: false }).limit(5),
      supabase.from("tasks").select("*").eq("archived", false).neq("status", "done").neq("status", "cancelled").lt("due_date", today).not("due_date", "is", null).order("due_date", { ascending: true }),
      supabase.from("tasks").select("*").eq("archived", false).neq("status", "done").neq("status", "cancelled").gte("due_date", today).lte("due_date", threeDaysFromNow).not("due_date", "is", null).order("due_date", { ascending: true }),
      supabase.from("tasks").select("id, title, status, updated_at").eq("archived", false).order("updated_at", { ascending: false }).limit(6),
    ]);

  const firstError = [notesCount, tasksCount, projectsCount, recentNotes, overdueTasks, upcomingTasks, activityFeed]
    .find((result) => result.error)?.error;
  if (firstError) throw firstError;

  return {
    counts: {
      notes: notesCount.count ?? 0,
      tasks: tasksCount.count ?? 0,
      projects: projectsCount.count ?? 0,
    },
    recentNotes: recentNotes.data ?? [],
    overdueTasks: (overdueTasks.data ?? []) as unknown as Task[],
    upcomingTasks: (upcomingTasks.data ?? []) as unknown as Task[],
    activityFeed: activityFeed.data ?? [],
  };
}

const PRIORITY_DOT_CLASSES: Record<string, string> = {
  urgent: "bg-destructive",
  high: "bg-warning",
  medium: "bg-info",
  low: "bg-primary",
  none: "bg-muted-foreground",
};

function flattenProjects(nodes: ProjectTree[]): ProjectTree[] {
  return nodes.flatMap((node) => [node, ...flattenProjects(node.children)]);
}

export default function Dashboard() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { openQuickAdd } = useOutletContext<AppLayoutOutletContext>();
  const [captureText, setCaptureText] = useState("");
  const [reviewDay, setReviewDay] = useLocalStorage("nexus_review_day", 5);
  const [reviewOpen, setReviewOpen] = useState(false);
  const completeRecurring = useCompleteRecurringTask();
  const { projectTree, isLoading: projectsLoading } = useProjects();
  const { data: suggestionCount = 0 } = usePendingSuggestionCount();

  const isReviewDay = new Date().getDay() === reviewDay;
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["dashboard"],
    queryFn: fetchDashboardData,
  });

  const postponeMutation = useMutation({
    mutationFn: async ({ id, dueDate }: { id: string; dueDate: string }) => {
      const newDate = format(addDays(new Date(`${dueDate}T00:00:00`), 1), "yyyy-MM-dd");
      return updateTask(id, { due_date: newDate });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["tasks"] });
      toast.success("Tarefa adiada para amanhã");
    },
    onError: () => toast.error("Não foi possível adiar a tarefa"),
  });

  const allDueTasks = useMemo(
    () => (data ? [...data.overdueTasks, ...data.upcomingTasks] : []),
    [data],
  );
  const activeProjects = useMemo(
    () => flattenProjects(projectTree)
      .filter((project) => project.status === "active")
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, 4),
    [projectTree],
  );

  function submitCapture(event?: React.FormEvent) {
    event?.preventDefault();
    const text = captureText.trim();
    if (!text) return;
    openQuickAdd(text);
    setCaptureText("");
  }

  if (isLoading) return <DashboardSkeleton />;
  if (isError || !data) {
    return (
      <PageTransition>
        <Card className="p-8 text-center">
          <p className="font-medium">Não foi possível carregar seu Início.</p>
          <p className="mt-1 text-sm text-muted-foreground">Seus dados continuam salvos. Tente carregar novamente.</p>
          <Button className="mt-4" onClick={() => refetch()}>Tentar novamente</Button>
        </Card>
      </PageTransition>
    );
  }

  const isEmptyWorkspace = data.counts.notes + data.counts.tasks + data.counts.projects === 0;

  return (
    <PageTransition>
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-sm text-muted-foreground">
              {format(new Date(), "EEEE, d 'de' MMMM", { locale: ptBR })}
            </p>
            <h1 className="mt-1 font-heading text-2xl font-bold tracking-tight md:text-3xl">{getGreeting()}.</h1>
          </div>
          <div className="flex gap-4 text-xs text-muted-foreground">
            <button className="hover:text-foreground" onClick={() => navigate("/notes")}>{data.counts.notes} notas</button>
            <button className="hover:text-foreground" onClick={() => navigate("/tasks")}>{data.counts.tasks} tarefas</button>
            <button className="hover:text-foreground" onClick={() => navigate("/projects")}>{data.counts.projects} projetos</button>
          </div>
        </header>

        <section aria-labelledby="capture-title" className="overflow-hidden rounded-2xl border border-primary/20 bg-card shadow-sm">
          <div className="h-1 bg-primary/80" />
          <div className="p-5 md:p-6">
            <div className="mb-4 flex items-start justify-between gap-4">
              <div>
                <h2 id="capture-title" className="flex items-center gap-2 font-heading text-lg font-semibold">
                  <Sparkles className="h-5 w-5 text-primary" />
                  Escreva do jeito que pensar
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">A IA separa notas e tarefas. Você revisa antes de salvar.</p>
              </div>
              <Button variant="ghost" size="sm" className="hidden shrink-0 sm:inline-flex" onClick={() => openQuickAdd()}>
                <Mic className="mr-2 h-4 w-4" /> Ditar
              </Button>
            </div>
            <form onSubmit={submitCapture}>
              <Textarea
                value={captureText}
                onChange={(event) => setCaptureText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    submitCapture();
                  }
                }}
                placeholder="Ex.: ligar para o contador amanhã sobre o DAS e anotar o que ele orientar"
                aria-label="Capturar uma ideia, nota ou tarefa"
                className="min-h-[92px] resize-none border-border/70 bg-background text-base focus-visible:ring-primary/30"
              />
              <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-muted-foreground">Enter para organizar · Shift+Enter para nova linha</p>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" className="sm:hidden" onClick={() => openQuickAdd()}>
                    <Mic className="mr-2 h-4 w-4" /> Usar voz
                  </Button>
                  <Button type="submit" disabled={!captureText.trim()} className="flex-1 sm:flex-none">
                    Organizar com IA <ArrowRight className="ml-2 h-4 w-4" />
                  </Button>
                </div>
              </div>
            </form>
          </div>
        </section>

        {isEmptyWorkspace && (
          <Card>
            <CardHeader><CardTitle className="text-base">Seu primeiro ciclo em 3 passos</CardTitle></CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-3">
              {[
                ["1. Capture", "Escreva ou fale qualquer pensamento, sem escolher onde ele pertence."],
                ["2. Revise", "Confirme se virou nota ou tarefa e ajuste o que precisar."],
                ["3. Conecte", "Ligue itens a projetos e pergunte ao NexusBot quando precisar."],
              ].map(([title, description]) => (
                <div key={title} className="rounded-lg border border-border p-3">
                  <p className="text-sm font-medium">{title}</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        {suggestionCount > 0 && (
          <button
            onClick={() => navigate("/suggestions")}
            className="flex items-center gap-3 rounded-xl border border-primary/20 bg-primary/5 p-4 text-left transition-colors hover:bg-primary/10"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Sparkles className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{suggestionCount} {suggestionCount === 1 ? "conexão esperando" : "conexões esperando"} sua revisão</span>
              <span className="block text-xs text-muted-foreground">A IA encontrou relações possíveis entre seus itens.</span>
            </span>
            <ArrowRight className="h-4 w-4 shrink-0 text-primary" />
          </button>
        )}

        {isReviewDay && (
          <div className="relative rounded-xl border border-border bg-card p-4 md:p-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
              <div className="flex-1">
                <p className="flex items-center gap-2 text-sm font-medium text-primary"><Sparkles className="h-4 w-4" /> Revisão semanal</p>
                <p className="mt-1 text-sm text-muted-foreground">Reserve alguns minutos para revisar pendências e organizar a próxima semana.</p>
              </div>
              <Button variant="outline" onClick={() => setReviewOpen(true)}>Iniciar revisão</Button>
            </div>
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="ghost" size="icon" className="absolute right-2 top-2 h-7 w-7 text-muted-foreground" aria-label="Configurar dia da revisão">
                  <Settings className="h-3.5 w-3.5" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-56" align="end">
                <Label className="mb-2 block text-xs text-muted-foreground">Dia da revisão</Label>
                <Select value={String(reviewDay)} onValueChange={(value) => setReviewDay(Number(value))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {DAY_NAMES.map((name, index) => <SelectItem key={name} value={String(index)}>{name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </PopoverContent>
            </Popover>
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <div>
                <CardTitle className="flex items-center gap-2 text-base"><AlertTriangle className="h-4 w-4 text-warning" /> Prioridades</CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">Atrasadas e com prazo nos próximos 3 dias</p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => navigate("/tasks")}>Ver tarefas</Button>
            </CardHeader>
            <CardContent>
              {allDueTasks.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center">
                  <Check className="mx-auto mb-2 h-5 w-5 text-success" />
                  <p className="text-sm font-medium">Nenhum prazo urgente</p>
                  <p className="mt-1 text-xs text-muted-foreground">Capture o próximo passo quando ele surgir.</p>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {allDueTasks.slice(0, 7).map((task) => {
                    const dueDate = task.due_date;
                    if (!dueDate) return null;
                    const due = new Date(`${dueDate}T00:00:00`);
                    const overdue = isBefore(due, startOfDay(new Date()));
                    return (
                      <SwipeableItem
                        key={task.id}
                        onSwipeRight={() => completeRecurring.mutate(task)}
                        onSwipeLeft={() => postponeMutation.mutate({ id: task.id, dueDate })}
                        rightIcon={Check}
                        leftIcon={ClockIcon}
                        rightBgColor="bg-success"
                        leftBgColor="bg-warning"
                      >
                        <button onClick={() => navigate(`/tasks/${task.id}`)} className="flex min-h-[44px] w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-accent">
                          <span className={`h-2 w-2 shrink-0 rounded-full ${PRIORITY_DOT_CLASSES[task.priority] ?? PRIORITY_DOT_CLASSES.none}`} />
                          <span className="flex-1 truncate text-foreground">{task.title}</span>
                          <Badge variant={overdue ? "destructive" : "secondary"} className="shrink-0 text-xs">
                            {overdue ? "Atrasada" : isToday(due) ? "Hoje" : format(due, "dd/MM")}
                          </Badge>
                        </button>
                      </SwipeableItem>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <CardTitle className="flex items-center gap-2 text-base"><FolderKanban className="h-4 w-4 text-primary" /> Em andamento</CardTitle>
              <Button variant="ghost" size="sm" onClick={() => navigate("/projects")}>Ver projetos</Button>
            </CardHeader>
            <CardContent>
              {projectsLoading ? (
                <p className="text-sm text-muted-foreground">Carregando projetos…</p>
              ) : activeProjects.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center">
                  <p className="text-sm font-medium">Nenhum projeto ativo</p>
                  <Button variant="link" className="mt-1 h-auto p-0 text-xs" onClick={() => navigate("/projects")}>Criar um projeto</Button>
                </div>
              ) : (
                <div className="space-y-4">
                  {activeProjects.map((project) => (
                    <button key={project.id} onClick={() => navigate(`/projects/${project.id}`)} className="block w-full text-left">
                      <span className="flex items-center gap-2 text-sm font-medium">
                        {project.emoji && <span>{project.emoji}</span>}
                        <span className="truncate">{project.title}</span>
                        <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">{project.progressPercent}%</span>
                      </span>
                      <Progress value={project.progressPercent} className="mt-2 h-1.5" />
                      <span className="mt-1.5 block text-[11px] text-muted-foreground">
                        {project.totalTasksRecursive === 0 ? "Sem tarefas vinculadas" : `${project.doneTasksRecursive} de ${project.totalTasksRecursive} tarefas concluídas`}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><ClockIcon className="h-4 w-4 text-muted-foreground" /> Notas recentes</CardTitle></CardHeader>
            <CardContent>
              {data.recentNotes.length === 0 ? <p className="text-sm text-muted-foreground">Nenhuma nota ainda.</p> : (
                <div className="flex flex-col gap-1">
                  {data.recentNotes.map((note) => (
                    <button key={note.id} onClick={() => navigate(`/notes/${note.id}`)} className="flex min-h-[44px] items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-accent">
                      <StickyNote className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span className="flex-1 truncate text-foreground">{note.emoji && `${note.emoji} `}{note.title}</span>
                      <span className="text-xs text-muted-foreground">{format(new Date(note.updated_at), "dd/MM")}</span>
                    </button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><Activity className="h-4 w-4 text-muted-foreground" /> Atividade recente</CardTitle></CardHeader>
            <CardContent>
              {data.activityFeed.length === 0 ? <p className="text-sm text-muted-foreground">Nenhuma atividade ainda.</p> : (
                <div className="flex flex-col gap-1">
                  {data.activityFeed.map((item) => (
                    <button key={item.id} onClick={() => navigate(`/tasks/${item.id}`)} className="flex min-h-[44px] items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-accent">
                      <CheckSquare className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span className="flex-1 truncate text-foreground">{item.title}</span>
                      <Badge variant="secondary" className="hidden text-xs capitalize sm:inline-flex">{item.status.replace("_", " ")}</Badge>
                      <span className="text-xs text-muted-foreground">{format(new Date(item.updated_at), "dd/MM")}</span>
                    </button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <WeeklyReview open={reviewOpen} onOpenChange={setReviewOpen} />
      </div>
    </PageTransition>
  );
}
