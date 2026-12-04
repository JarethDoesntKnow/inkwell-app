export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown; form?: FormData; raw?: boolean } = {}): Promise<T> {
  const init: RequestInit = { method: opts.method || (opts.body || opts.form ? 'POST' : 'GET'), credentials: 'same-origin', headers: {} };
  if (opts.form) init.body = opts.form;
  else if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body);
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
  }
  let res: Response;
  try {
    res = await fetch(path.startsWith('/') ? path : `/api/${path}`, init);
  } catch {
    throw new ApiError(0, 'You are offline. Changes are saved locally and will sync when you reconnect.');
  }
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const j = await res.json();
      msg = j.error || msg;
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, msg || `Request failed (${res.status})`);
  }
  if (opts.raw) return res as unknown as T;
  const ct = res.headers.get('content-type') || '';
  return (ct.includes('json') ? res.json() : res.text()) as Promise<T>;
}

/** Cache JSON responses in localStorage so the app shell works offline. */
export async function cachedApi<T>(path: string, key = 'cache:' + path): Promise<T> {
  try {
    const v = await api<T>(path);
    try {
      localStorage.setItem(key, JSON.stringify(v));
    } catch {
      /* quota */
    }
    return v;
  } catch (e) {
    const c = localStorage.getItem(key);
    if (c && (e as ApiError).status === 0) return JSON.parse(c) as T;
    throw e;
  }
}

export function download(name: string, data: BlobPart | Uint8Array, type = 'application/octet-stream') {
  const blob = new Blob([data as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
