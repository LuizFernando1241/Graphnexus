import { authenticatedClient, readBody, corsHeaders, json, safeError, z } from '../_shared/http.ts';
import { embed, gatewayFailure, pauseCode } from '../_shared/gateway.ts';

const tables = { note: 'notes', task: 'tasks', project: 'projects' } as const;
const schema = z.object({ entity_type: z.enum(['note','task','project']).optional(), entity_id: z.string().uuid().optional(), all: z.boolean().optional(), resume: z.boolean().optional() })
  .refine(v => Boolean(v.entity_type) === Boolean(v.entity_id));

function buildText(type: string, row: Record<string, unknown>) {
  const clean = (v: unknown) => String(v ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return [type === 'note' ? 'Nota:' : type === 'task' ? 'Tarefa:' : 'Projeto:', clean(row.title),
    Array.isArray(row.tags) ? `Tags: ${row.tags.join(', ')}` : '',
    row.due_date ? `Vencimento: ${row.due_date}` : '', row.status ? `Status: ${row.status}` : '',
    row.priority ? `Prioridade: ${row.priority}` : '', clean(row.content ?? row.description)].filter(Boolean).join('\n').slice(0, 8000);
}
async function hashText(text: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))).map(b => b.toString(16).padStart(2,'0')).join('');
}
Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    const { client, userId } = await authenticatedClient(req);
    const body = await readBody(req, schema);
    const { data: lease, error: leaseError } = await client.rpc('begin_entity_index_run', { p_resume: body.resume ?? false, p_all: body.all ?? false });
    if (leaseError) throw leaseError;
    if (!lease) {
      const { data: state, error } = await client.from('entity_index_runs').select('paused_reason').eq('user_id', userId).single();
      if (error) throw error;
      return json({ ok: false, busy: !state.paused_reason, paused: state.paused_reason });
    }
    let completed = 0, skipped = 0, failed = 0;
    let paused: string | null = null;
    try {
      let query = client.from('entity_index_jobs').select('*').eq('state','pending').order('entity_version', { ascending: true }).limit(10);
      if (body.entity_type && body.entity_id) query = query.eq('entity_type',body.entity_type).eq('entity_id',body.entity_id);
      const { data: jobs, error } = await query;
      if (error) throw error;
      for (const job of jobs ?? []) {
        const type = job.entity_type as keyof typeof tables;
        if (!tables[type]) continue;
        try {
          const { data: row, error: rowError } = await client.from(tables[type]).select('*').eq('id',job.entity_id).maybeSingle();
          if (rowError) throw rowError;
          if (!row || row.archived) {
            const { error } = await client.from('entity_index_jobs').update({ state:'skipped' }).eq('entity_type',type).eq('entity_id',job.entity_id).eq('entity_version',job.entity_version);
            if (error) throw error;
            skipped++; continue;
          }
          const text = buildText(type,row);
          const hash = await hashText(text);
          const { data: existing, error: existingError } = await client.from('entity_embeddings').select('content_hash').eq('entity_type',type).eq('entity_id',job.entity_id).maybeSingle();
          if (existingError) throw existingError;
          if (existing?.content_hash === hash) {
            const { error } = await client.from('entity_index_jobs').update({ state:'completed', error_code:null }).eq('entity_type',type).eq('entity_id',job.entity_id).eq('entity_version',row.updated_at);
            if (error) throw error;
            skipped++; continue;
          }
          const vector = await embed(text);
          const { data: committed, error: commitError } = await client.rpc('commit_entity_index', { p_type:type,p_id:job.entity_id,p_version:row.updated_at,p_hash:hash,p_preview:text.slice(0,300),p_vector:vector,p_lease:lease });
          if (commitError) throw commitError;
          if (committed) completed++; else skipped++;
        } catch (error) {
          failed++; paused = pauseCode(error);
          await client.from('entity_index_jobs').update({ state:'failed',error_code:paused }).eq('entity_type',job.entity_type).eq('entity_id',job.entity_id).eq('entity_version',job.entity_version);
          // Unknown inference outcomes and provider denials are not automatically replayed.
          break;
        }
      }
    } finally {
      const { error } = await client.from('entity_index_runs').update({ lease_id:null,lease_until:null,paused_reason:paused }).eq('user_id',userId).eq('lease_id',lease);
      if (error) throw error;
    }
    const { count, error: countError } = await client.from('entity_index_jobs').select('entity_id',{ count:'exact',head:true }).eq('state','pending');
    if (countError) throw countError;
    return json({ ok: !failed, completed, skipped, failed, remaining: count ?? 0, paused });
  } catch (error) { return gatewayFailure(error) ?? safeError(error); }
});
