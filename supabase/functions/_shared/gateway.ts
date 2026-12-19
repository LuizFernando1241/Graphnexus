import type {} from './ai-gateway/models.d.ts';
import { streamChatCompletion, generateEmbeddings, GatewayError, type GeminiChatFields } from 'npm:@lovable.dev/ai-gateway@0.3.7';
import { json } from './http.ts';
export type ChatFields = GeminiChatFields;
export interface AssistantMessage {
  role: 'assistant'; content: string | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
}
/** Consume native streaming events to completion while retaining the app's JSON contract. */
export async function chat(fields: GeminiChatFields): Promise<{ choices: { message: AssistantMessage }[] }> {
  const stream = await streamChatCompletion({ ...fields, model: 'google/gemini-3-flash-preview' });
  let content = '';
  const calls = new Map<number, { id: string; type: 'function'; function: { name: string; arguments: string } }>();
  for await (const event of stream) {
    if (!('choices' in event)) continue;
    for (const choice of event.choices) {
      if (choice.index !== 0) continue;
      const delta = choice.delta;
      if (delta.refusal) throw new Error('Model declined the request');
      content += delta.content ?? '';
      for (const part of delta.tool_calls ?? []) {
        const call = calls.get(part.index) ?? { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (part.id) call.id = part.id;
        if (part.function?.name) call.function.name += part.function.name;
        call.function.arguments += part.function?.arguments ?? '';
        calls.set(part.index, call);
      }
    }
  }
  return { choices: [{ message: { role: 'assistant', content: content || null, tool_calls: [...calls.entries()].sort(([a], [b]) => a - b).map(([, c]) => c) } }] };
}
export async function embed(input: string): Promise<number[]> {
  const data = await generateEmbeddings({ model: 'google/gemini-embedding-001', input: input.slice(0, 8000), dimensions: 1536 });
  const vector = data.data[0]?.embedding;
  if (!vector || vector.length !== 1536 || !vector.every(Number.isFinite)) throw new Error('Invalid embedding response');
  return vector;
}
export function gatewayFailure(error: unknown): Response | null {
  if (!(error instanceof GatewayError)) return null;
  console.error('AI request failed', { code: error.code, ids: error.ids, outcome: error.outcome });
  const status = [402, 403, 429].includes(error.httpStatus ?? 0) ? error.httpStatus ?? 502 : 502;
  return json({ error: status === 402 ? 'Créditos de IA indisponíveis.' : status === 403 ? 'Acesso à IA não autorizado.' : status === 429 ? 'IA ocupada. Tente novamente mais tarde.' : 'A IA não concluiu a solicitação. Tente novamente quando estiver disponível.' }, status);
}
export function pauseCode(error: unknown): string {
  return error instanceof GatewayError ? error.code : 'operation_failed';
}
