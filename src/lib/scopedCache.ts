import { get, set, del } from 'idb-keyval';
import type { PersistedClient, Persister } from '@tanstack/react-query-persist-client';
export function accountCacheKey(userId: string) { return `nexus_cache:account:${userId}`; }
export function createAccountPersister(userId: string): Persister {
  const key = accountCacheKey(userId);
  return { persistClient: (client: PersistedClient) => set(key, client), restoreClient: () => get<PersistedClient>(key), removeClient: () => del(key) };
}
