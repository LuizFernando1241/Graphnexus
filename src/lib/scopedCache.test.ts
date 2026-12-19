import { describe, expect, it, vi } from 'vitest';
const values = vi.hoisted(() => new Map<string, unknown>());
vi.mock('idb-keyval', () => ({ get: async (k: string) => values.get(k), set: async (k: string, v: unknown) => { values.set(k,v); }, del: async (k: string) => { values.delete(k); } }));
import { accountCacheKey, createAccountPersister } from './scopedCache';
describe('cache entre contas', () => {
  it('não restaura dados da conta A ao entrar na conta B', async () => {
    const a=createAccountPersister('account-A'), b=createAccountPersister('account-B');
    const cache={timestamp:1,buster:'',clientState:{queries:[],mutations:[]}};
    await a.persistClient(cache);
    expect(await a.restoreClient()).toEqual(cache);
    expect(await b.restoreClient()).toBeUndefined();
    expect(accountCacheKey('account-A')).not.toBe(accountCacheKey('account-B'));
  });
});
