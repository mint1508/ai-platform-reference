export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api/backend${path}`, {
    method: init?.method ?? 'GET',
    headers: { 'content-type': 'application/json' },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = Array.isArray(body.message) ? body.message.join(', ') : body.message;
    throw new ApiError(message ?? `Request failed (${res.status})`, res.status);
  }
  return body as T;
}

export interface Workspace {
  id: string;
  name: string;
}

export interface DocumentRow {
  id: string;
  title: string;
  status: 'pending' | 'indexed' | 'failed' | 'deleting';
  chunkCount: number;
  lastError: string | null;
}

export interface Source {
  /** The [n] the answer cites this source by. */
  citation: number;
  document_id: string;
  title: string;
  snippet: string;
  score: number;
}

export interface Answer {
  answer: string;
  sources: Source[];
  mode: 'llm' | 'offline';
}
