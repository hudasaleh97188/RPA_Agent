import { useCallback, useEffect, useState } from 'react';

export interface Me { id: number; name: string; role: 'builder' | 'approver' | 'operator' | 'auditor' | 'admin' }

// Development sign-in (no real security): the chosen user id is sent as a header. OIDC replaces this in phase 5.
export const getUserId = () => localStorage.getItem('rpa-user') ?? '';
export const setUserId = (id: number) => localStorage.setItem('rpa-user', String(id));

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init?.method ?? 'GET',
    headers: { 'x-user-id': getUserId(), ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json as T;
}

export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setError('');
    api<T>(path).then((d) => live && setData(d)).catch((e: Error) => live && setError(e.message));
    return () => { live = false; };
  }, [path, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, reload };
}
