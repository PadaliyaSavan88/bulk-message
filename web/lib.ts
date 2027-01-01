import { useCallback, useEffect, useRef, useState } from 'react';

export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const form = body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(`/api${url}`, {
      method,
      body: form ? body : body === undefined ? undefined : JSON.stringify(body),
      headers: form || body === undefined ? {} : { 'Content-Type': 'application/json' },
    });
  } catch {
    throw new Error("The app isn't running. Start it again from Terminal.");
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? 'Something went wrong.');
  return json as T;
}

type Topic = 'connection' | 'sheets' | 'sends';
const bus = new EventTarget();
let appOnline = true;
const source = new EventSource('/api/events');
source.onmessage = (e) => bus.dispatchEvent(new Event(e.data));
source.onopen = () => {
  appOnline = true;
  // Anything may have changed while we were away.
  ['app', 'connection', 'sheets', 'sends'].forEach((t) => bus.dispatchEvent(new Event(t)));
};
source.onerror = () => { appOnline = false; bus.dispatchEvent(new Event('app')); };

export function useAppOnline() {
  const [online, set] = useState(appOnline);
  useEffect(() => {
    const update = () => set(appOnline);
    bus.addEventListener('app', update);
    return () => bus.removeEventListener('app', update);
  }, []);
  return online;
}

/** Loads a URL and reloads it whenever the server says that topic changed. */
export function useLive<T>(url: string, topic: Topic) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const n = ++latest.current;
    try {
      const value = await api<T>('GET', url);
      if (n === latest.current) { setData(value); setError(null); }
    } catch (e) {
      if (n === latest.current) setError((e as Error).message);
    }
  }, [url]);
  useEffect(() => {
    void reload();
    const listener = () => void reload();
    bus.addEventListener(topic, listener);
    return () => { latest.current++; bus.removeEventListener(topic, listener); };
  }, [reload, topic]);
  return { data, error, reload };
}

/** Runs an action, tracking whether it's busy and what went wrong. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  };
  return { busy, error, run, setError };
}

export function useHash() {
  const [hash, set] = useState(location.hash.slice(1) || '/');
  useEffect(() => {
    const update = () => set(location.hash.slice(1) || '/');
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);
  return hash;
}

export const go = (path: string) => { location.hash = path; };
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
export const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
