'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Answer, api, ApiError, DocumentRow, Workspace } from '@/lib/client';
import { Chat } from './Chat';

export function WorkspaceView() {
  const router = useRouter();
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [docs, setDocs] = useState<DocumentRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const loadDocs = useCallback(async (ws: Workspace) => {
    setDocs(await api<DocumentRow[]>(`/workspaces/${ws.id}/documents`));
  }, []);

  const fail = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) router.replace('/login');
      else setError((e as Error).message);
    },
    [router],
  );

  useEffect(() => {
    api<Workspace[]>('/workspaces')
      .then(async ([first]) => {
        if (!first) return setError('You are not a member of any workspace.');
        setWorkspace(first);
        await loadDocs(first);
      })
      .catch(fail);
  }, [loadDocs, fail]);

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setError(null);
    let ok = true;
    try {
      await action();
    } catch (e) {
      ok = false;
      fail(e);
    }
    if (workspace) await loadDocs(workspace).catch(() => undefined);
    return ok;
  }

  async function logout() {
    await fetch('/api/session', { method: 'DELETE' });
    router.replace('/login');
  }

  if (!workspace) {
    return (
      <main className="page">{error ? <p className="error">{error}</p> : <p>Loading…</p>}</main>
    );
  }

  const base = `/workspaces/${workspace.id}`;
  return (
    <main className="page">
      <header className="row">
        <h1>{workspace.name}</h1>
        <button className="link" onClick={logout}>
          Sign out
        </button>
      </header>
      {error && <p className="error">{error}</p>}

      <div className="columns">
        <section className="stack">
          <h2>Documents</h2>
          <ul className="docs">
            {docs.map((d) => (
              <li key={d.id} className="row">
                <span title={d.lastError ?? undefined}>
                  {d.title} <span className={`badge ${d.status}`}>{d.status}</span>
                </span>
                <span className="row">
                  {d.status !== 'deleting' && (
                    <button
                      className="link"
                      onClick={() =>
                        run(() => api(`${base}/documents/${d.id}/reindex`, { method: 'POST' }))
                      }
                    >
                      {d.status === 'failed' ? 'Retry' : 'Reindex'}
                    </button>
                  )}
                  <button
                    className="link"
                    onClick={() =>
                      run(() => api(`${base}/documents/${d.id}`, { method: 'DELETE' }))
                    }
                  >
                    Delete
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <AddDocument
            onSubmit={(title, content) =>
              run(() => api(`${base}/documents`, { method: 'POST', body: { title, content } }))
            }
          />
        </section>

        <Chat
          ask={(question) =>
            api<Answer>(`${base}/assistant/ask`, { method: 'POST', body: { question } })
          }
        />
      </div>
    </main>
  );
}

function AddDocument({
  onSubmit,
}: {
  onSubmit: (title: string, content: string) => Promise<boolean>;
}) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);

  async function loadFile(file: File | undefined) {
    if (!file) return;
    setContent(await file.text());
    if (!title) setTitle(file.name.replace(/\.(md|txt)$/, ''));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    // Keep the text if it was rejected, so it can be fixed and sent again.
    if (await onSubmit(title, content)) {
      setTitle('');
      setContent('');
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="card stack">
      <h3>Add a document</h3>
      <input
        placeholder="Title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        required
      />
      <textarea
        placeholder="Paste text or markdown"
        rows={6}
        value={content}
        onChange={(e) => setContent(e.target.value)}
        required
      />
      <input
        type="file"
        accept=".md,.txt,text/plain,text/markdown"
        onChange={(e) => loadFile(e.target.files?.[0])}
      />
      <button disabled={busy}>{busy ? 'Indexing…' : 'Add and index'}</button>
    </form>
  );
}
