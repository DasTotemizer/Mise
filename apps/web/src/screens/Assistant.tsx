import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from '../components/icons';
import { TopBar } from '../components/ui';
import { addToShoppingList } from '../lib/actions';
import { api, errorText } from '../lib/api';
import { uuid } from '../lib/ids';
import { notify, send } from '../lib/store';
import { ingredientsFromLines, stepsFromLines } from './Recipes';
import { shortDate } from '../lib/derived';

type Proposal =
  | { kind: 'shopping_items'; items: { text: string; quantity: number }[]; reason: string }
  | {
      kind: 'recipe';
      recipe: { title: string; description: string; servings: number | null; prepMinutes: number | null; cookMinutes: number | null; ingredients: string[]; steps: string[] };
      exclusionHits: { term: string; ingredient: string; hard: boolean }[];
    }
  | { kind: 'meal'; date: string; slot: 'breakfast' | 'lunch' | 'dinner'; title: string; recipeId: string | null };

interface Msg {
  role: 'user' | 'assistant';
  content: string;
  proposals?: Proposal[];
  done?: boolean[];
}

const KEY = 'mise-assistant';
const IDEAS = ['What can I make tonight with what we have?', 'What needs using up this week?', 'Plan three easy dinners for next week', 'How is the food budget looking?'];

export function Assistant() {
  const [msgs, setMsgs] = useState<Msg[]>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(KEY) ?? '[]');
    } catch {
      return [];
    }
  });
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const nav = useNavigate();
  useEffect(() => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(msgs.slice(-30)));
    } catch {
      /* storage full or blocked */
    }
    end.current?.scrollIntoView({ behavior: 'smooth' });
  }, [msgs]);

  const ask = async (q: string) => {
    if (!q.trim() || busy) return;
    const next: Msg[] = [...msgs, { role: 'user', content: q.trim() }];
    setMsgs(next);
    setText('');
    setBusy(true);
    try {
      const r = await api<{ reply: string; proposals: Proposal[] }>('/api/assistant/chat', { body: { messages: next.slice(-20).map(({ role, content }) => ({ role, content })) } });
      setMsgs([...next, { role: 'assistant', content: r.reply, proposals: r.proposals, done: r.proposals.map(() => false) }]);
    } catch (e) {
      setMsgs([...next, { role: 'assistant', content: errorText(e) }]);
    } finally {
      setBusy(false);
    }
  };

  const accept = async (mi: number, pi: number, p: Proposal) => {
    if (p.kind === 'shopping_items') for (const it of p.items) await addToShoppingList(it.text, { quantity: it.quantity });
    if (p.kind === 'meal') {
      await send('entity.upsert', { entity: 'meals', id: uuid(), fields: { date: p.date, slot: p.slot, kind: p.recipeId ? 'recipe' : 'simple', recipeId: p.recipeId, title: p.title } }, 0);
      notify(`Planned ${p.title}`);
    }
    if (p.kind === 'recipe') {
      const id = uuid();
      const r = p.recipe;
      await send('entity.upsert', { entity: 'recipes', id, fields: { title: r.title, description: r.description || null, servings: r.servings, prepMinutes: r.prepMinutes, cookMinutes: r.cookMinutes, ingredients: ingredientsFromLines(r.ingredients), steps: stepsFromLines(r.steps), aiGenerated: true } }, 0);
      nav(`/recipes/${id}`);
    }
    setMsgs((m) => m.map((x, i) => (i === mi ? { ...x, done: x.done?.map((d, j) => (j === pi ? true : d)) } : x)));
  };

  return (
    <>
      <TopBar title="Kitchen assistant" back actions={msgs.length > 0 && <button className="btn ghost sm" onClick={() => setMsgs([])}>Clear</button>} />
      <div className="page" style={{ paddingBottom: 140 }}>
        {msgs.length === 0 && (
          <div className="stack lg">
            <p className="soft">Ask about your stock, recipes, meals or budget. Suggestions only happen when you confirm them.</p>
            <div className="stack">
              {IDEAS.map((q) => (
                <button key={q} className="btn secondary" style={{ justifyContent: 'flex-start', whiteSpace: 'normal', textAlign: 'left', minHeight: 52 }} onClick={() => ask(q)}>
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="stack">
          {msgs.map((m, mi) => (
            <div key={mi} className="stack" style={{ alignItems: m.role === 'user' ? 'flex-end' : 'flex-start' }}>
              <div className={`chat-bubble ${m.role === 'user' ? 'me' : 'them'}`}>{m.content}</div>
              {m.proposals?.map((p, pi) => (
                <div key={pi} className="card stack" style={{ width: '100%' }}>
                  {p.kind === 'shopping_items' && (
                    <>
                      <div className="strong">Add to shopping list</div>
                      <ul style={{ margin: 0, paddingLeft: 20 }}>
                        {p.items.map((it, k) => (
                          <li key={k}>
                            {it.quantity > 1 ? `${it.quantity} × ` : ''}
                            {it.text}
                          </li>
                        ))}
                      </ul>
                      {p.reason && <p className="tiny soft">{p.reason}</p>}
                    </>
                  )}
                  {p.kind === 'meal' && (
                    <div>
                      <span className="strong">Plan {p.title}</span> <span className="soft small">for {shortDate(p.date)}, {p.slot}</span>
                    </div>
                  )}
                  {p.kind === 'recipe' && (
                    <>
                      <div className="strong">{p.recipe.title}</div>
                      {p.recipe.description && <p className="small soft">{p.recipe.description}</p>}
                      <p className="small">{p.recipe.ingredients.length} ingredients · {p.recipe.steps.length} steps</p>
                      {p.exclusionHits.length > 0 && (
                        <p className={`small card ${p.exclusionHits.some((h) => h.hard) ? 'bad' : 'warn'}`}>Contains {p.exclusionHits.map((h) => h.term).join(', ')}, which someone avoids.</p>
                      )}
                    </>
                  )}
                  <button className="btn sm" disabled={m.done?.[pi]} onClick={() => accept(mi, pi, p)}>
                    {m.done?.[pi] ? 'Done' : p.kind === 'recipe' ? 'Save recipe' : p.kind === 'meal' ? 'Add to planner' : 'Add to list'}
                  </button>
                </div>
              ))}
            </div>
          ))}
          {busy && <div className="chat-bubble them soft">Thinking…</div>}
          <div ref={end} />
        </div>
      </div>
      <form
        className="row"
        style={{ position: 'fixed', left: 0, right: 0, bottom: 'calc(var(--nav-h) + env(safe-area-inset-bottom))', padding: '10px 16px', background: 'var(--bg)', borderTop: '1px solid var(--line)', zIndex: 25 }}
        onSubmit={(e) => {
          e.preventDefault();
          void ask(text);
        }}
      >
        <input className="input grow" placeholder="Ask about your kitchen" value={text} onChange={(e) => setText(e.target.value)} aria-label="Message" />
        <button className="icon-btn filled" aria-label="Send" disabled={!text.trim() || busy}>
          <Icon name="chevron" />
        </button>
      </form>
    </>
  );
}
