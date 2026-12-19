import { useMutation, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { updateTask } from '@/lib/api/tasks';
import { triggerEmbed } from '@/lib/api/embedding';
import { invalidateAllEntities } from '@/lib/cache';
import type { Task } from '@/types/entities';
export function parseRecurrenceRule(rule: string): { unit: 'day' | 'week' | 'month' | 'custom_days'; interval: number } | null {
  const match=rule.match(/^every:([1-9]\d*):(day|week|month|custom_days)$/);
  if (!match || Number(match[1]) > 365) return null;
  const unit=match[2];
  if (unit!=='day' && unit!=='week' && unit!=='month' && unit!=='custom_days') return null;
  return {unit,interval:Number(match[1])};
}
export function useCompleteRecurringTask() {
  const qc=useQueryClient();
  return useMutation({
    mutationFn: async (task: Task) => {
      const {data,error}=await supabase.rpc('complete_recurring_task',{p_id:task.id,p_today:format(new Date(),'yyyy-MM-dd')});
      if(error) throw error;
      triggerEmbed('task',task.id);
      if(data) triggerEmbed('task',data);
      toast.success(data ? 'Tarefa concluída — próxima ocorrência criada' : 'Tarefa concluída');
    },
    onSuccess:()=>invalidateAllEntities(qc),
    onError:()=>toast.error('Não foi possível concluir. Nenhuma alteração parcial foi salva.'),
  });
}
export function useSkipRecurringTask() {
  const qc=useQueryClient();
  return useMutation({
    mutationFn:async (task:Task)=>{
      if(!task.recurrence_rule) throw new Error('Tarefa não recorrente');
      const today=format(new Date(),'yyyy-MM-dd');
      const {data:next,error}=await supabase.rpc('next_recurrence_date',{p_base:task.due_date ?? today,p_rule:task.recurrence_rule,p_days:task.recurrence_days ?? [],p_today:today});
      if(error || !next) throw error ?? new Error('Data inválida');
      if(task.recurrence_end_date && next>task.recurrence_end_date) { toast.info('Recorrência encerrada — não há mais datas'); return; }
      await updateTask(task.id,{due_date:next,status:next<=today ? 'todo' : 'backlog'});
      toast.success('Ocorrência pulada para a próxima data');
    },onSuccess:()=>invalidateAllEntities(qc),onError:()=>toast.error('Erro ao pular ocorrência'),
  });
}
