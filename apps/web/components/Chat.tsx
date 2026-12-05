'use client';

import { FormEvent, useState } from 'react';
import { Answer } from '@/lib/client';

type Turn = { question: string; answer?: Answer; error?: string };

const EXAMPLES = [
  'How long before a page escalates to the secondary?',
  'When do I need to write a postmortem?',
  'Can I deploy on a Friday?',
];

export function Chat({ ask }: { ask: (question: string) => Promise<Answer> }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);

  async function send(q: string) {
    if (!q.trim()) return;
    setBusy(true);
    setQuestion('');
    setTurns((t) => [...t, { question: q }]);
    let result: Partial<Turn>;
    try {
      result = { answer: await ask(q) };
    } catch (e) {
      result = { error: (e as Error).message };
    }
    setTurns((t) => t.map((turn, i) => (i === t.length - 1 ? { ...turn, ...result } : turn)));
    setBusy(false);
  }

  return (
    <section className="stack chat">
      <h2>Assistant</h2>
      {turns.length === 0 && (
        <div className="stack muted">
          <p>Ask about the documents in this workspace. Try:</p>
          {EXAMPLES.map((q) => (
            <button key={q} className="link left" onClick={() => send(q)}>
              {q}
            </button>
          ))}
        </div>
      )}
      {turns.map((t, i) => (
        <div key={i} className="stack">
          <p className="question">{t.question}</p>
          {t.error && <p className="error">{t.error}</p>}
          {!t.answer && !t.error && <p className="muted">Thinking…</p>}
          {t.answer && (
            <div className="card answer">
              {t.answer.mode === 'offline' && (
                <span className="badge pending">offline demo mode</span>
              )}
              <p className="pre">{t.answer.answer}</p>
              {t.answer.sources.length > 0 && (
                <ul className="sources">
                  {t.answer.sources.map((s) => (
                    <li key={s.citation}>
                      <span className="muted">[{s.citation}]</span> <strong>{s.title}</strong>{' '}
                      <span className="muted">({s.score.toFixed(2)})</span>
                      <div className="muted">{s.snippet}…</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      ))}
      <form
        className="row"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void send(question);
        }}
      >
        <input
          placeholder="Ask a question"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          disabled={busy}
        />
        <button disabled={busy || !question.trim()}>Ask</button>
      </form>
    </section>
  );
}
