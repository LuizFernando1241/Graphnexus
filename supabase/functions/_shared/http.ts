import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@3.25.76';
export { corsHeaders, z };
export function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}
export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export async function authenticatedClient(req: Request) {
  const auth = req.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ') || !auth.slice(7).trim()) throw new HttpError(401, 'Unauthorized');
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_ANON_KEY');
  if (!url || !key) throw new HttpError(500, 'Service unavailable');
  const client = createClient(url, key, { global: { headers: { Authorization: auth } } });
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) throw new HttpError(401, 'Unauthorized');
  return { client, userId: data.user.id };
}
export async function readBody<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  const text = await req.text();
  if (new TextEncoder().encode(text).length > 100000) throw new HttpError(413, 'Request too large');
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new HttpError(400, 'Invalid JSON'); }
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new HttpError(400, 'Invalid request');
  return parsed.data;
}
const project = z.object({ id: z.string().uuid(), title: z.string().max(200) });
export const captureSchema = z.object({
  text: z.string().trim().min(1).max(4000), projects: z.array(project).max(50).optional(),
  today: z.string().max(10).optional(), now: z.string().max(40).optional(), timezone: z.string().max(100).optional(),
  hints: z.array(z.string().max(200)).max(6).optional(),
});
export const chatSchema = z.object({ messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(8000) })).min(1).max(20) });
export function safeError(error: unknown) {
  if (error instanceof HttpError) return json({ error: error.message }, error.status);
  console.error('Function failed', { code: 'internal_error' });
  return json({ error: 'Não foi possível concluir. Seus dados permanecem salvos.' }, 500);
}
