import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  checkExclusions,
  ingredientAvailability,
  parseIngredientLine,
  suggestionsFor,
  todayISO,
  type MealSlot,
  type Rating,
  type Recipe,
  type RecipeIngredient,
  type RecipeStep,
} from '@mise/shared';
import { Icon } from '../components/icons';
import { Empty, Field, Seg, Sheet, Stepper, TopBar, useConfirm, useDebounced, useWakeLock } from '../components/ui';
import { useMembers, useStock } from '../lib/derived';
import { addToShoppingList } from '../lib/actions';
import { api, errorText } from '../lib/api';
import { uuid } from '../lib/ids';
import { notify, rows, send, useMe, useView } from '../lib/store';

const RATING_LABEL: Record<Rating, string> = { loved: 'Loved it', enjoyed: 'Enjoyed', okay: 'It was okay', never_again: 'Never again' };

function recipeImage(r: Pick<Recipe, 'imageFileId' | 'imageUrl'>) {
  return r.imageFileId ? `/api/files/${r.imageFileId}` : r.imageUrl;
}

function useExclusions() {
  const view = useView();
  return useMemo(() => rows(view, 'exclusions'), [view.exclusions]);
}

/* ------------------------------------------------------------------ */
/* List                                                                 */
/* ------------------------------------------------------------------ */

type RFilter = 'all' | 'can_make' | 'favourite' | 'batch' | 'loved';

export function RecipeList() {
  const view = useView();
  const me = useMe();
  const stock = useStock();
  const exclusions = useExclusions();
  const [q, setQ] = useState('');
  const [f, setF] = useState<RFilter>('all');
  const dq = useDebounced(q.trim().toLowerCase(), 120);
  const list = useMemo(() => {
    const ratings = rows(view, 'ratings');
    return rows(view, 'recipes')
      .map((r) => ({ r, avail: ingredientAvailability(r, stock), hits: checkExclusions(r, exclusions), mine: ratings.find((x) => x.recipeId === r.id && x.userId === me.id)?.rating }))
      .filter(({ r, avail, mine }) => {
        if (dq && !`${r.title} ${r.cuisine ?? ''} ${r.categories.join(' ')} ${r.ingredients.map((i) => i.name).join(' ')}`.toLowerCase().includes(dq)) return false;
        if (f === 'can_make') return avail.status === 'all';
        if (f === 'favourite') return r.favourite;
        if (f === 'batch') return r.batchFriendly;
        if (f === 'loved') return mine === 'loved';
        return mine !== 'never_again' || !!dq;
      })
      .sort((a, b) => Number(b.r.favourite) - Number(a.r.favourite) || a.r.title.localeCompare(b.r.title));
  }, [view.recipes, view.ratings, stock, exclusions, dq, f, me.id]);

  return (
    <>
      <TopBar
        title="Recipes"
        actions={
          <>
            <Link className="icon-btn" to="/recipes/import" aria-label="Import a recipe">
              <Icon name="link" />
            </Link>
            <Link className="icon-btn filled" to="/recipes/new" aria-label="New recipe">
              <Icon name="plus" />
            </Link>
          </>
        }
      />
      <div className="page">
        <div className="search">
          <Icon name="search" size={20} />
          <input className="input" type="search" placeholder="Search recipes or ingredients" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search recipes" />
        </div>
        <div className="chips">
          {(
            [
              ['all', 'All'],
              ['can_make', 'Can make now'],
              ['favourite', 'Favourites'],
              ['loved', 'I loved'],
              ['batch', 'Batch cook'],
            ] as [RFilter, string][]
          ).map(([v, l]) => (
            <button key={v} className={`chip ${f === v ? 'on' : ''}`} onClick={() => setF(v)}>
              {l}
            </button>
          ))}
        </div>
        {list.length === 0 ? (
          <Empty icon="book" title={rows(view, 'recipes').length ? 'No recipes match' : 'No recipes yet'}>
            <div className="row" style={{ justifyContent: 'center' }}>
              <Link className="btn sm" to="/recipes/import">
                Import one
              </Link>
              <Link className="btn secondary sm" to="/recipes/new">
                Write one
              </Link>
            </div>
          </Empty>
        ) : (
          <div className="list">
            {list.map(({ r, avail, hits }) => (
              <Link key={r.id} to={`/recipes/${r.id}`} className="item">
                {recipeImage(r) ? <img className="thumb" src={recipeImage(r)!} alt="" loading="lazy" /> : <div className="thumb"><Icon name="book" /></div>}
                <div className="grow">
                  <div className="strong ellipsis">
                    {r.favourite && <Icon name="heart" size={14} style={{ color: 'var(--accent)', marginRight: 4, verticalAlign: '-2px' }} />}
                    {r.title}
                  </div>
                  <div className="small soft ellipsis">{[r.prepMinutes || r.cookMinutes ? `${(r.prepMinutes ?? 0) + (r.cookMinutes ?? 0)} min` : null, r.servings ? `Serves ${r.servings}` : null, r.cuisine].filter(Boolean).join(' · ')}</div>
                </div>
                {hits.some((h) => h.hard) ? (
                  <span className="badge bad">Excluded</span>
                ) : (
                  <span className={`badge ${avail.status === 'all' ? 'ok' : avail.status === 'some_missing' ? 'warn' : ''}`}>{avail.status === 'all' ? 'Have it all' : `${avail.missing.length} missing`}</span>
                )}
              </Link>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Detail                                                               */
/* ------------------------------------------------------------------ */

export function RecipeDetail() {
  const { id } = useParams();
  const view = useView();
  const me = useMe();
  const members = useMembers();
  const nav = useNavigate();
  const stock = useStock();
  const exclusions = useExclusions();
  const [ask, confirmNode] = useConfirm();
  const recipe = view.recipes.get(id!);
  const [servings, setServings] = useState<number | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [adaptOpen, setAdaptOpen] = useState(false);
  if (!recipe || recipe.deleted) return <><TopBar title="Recipe" back /><div className="page"><Empty icon="book" title="This recipe has been removed" /></div></>;
  const avail = ingredientAvailability(recipe, stock);
  const hits = checkExclusions(recipe, exclusions);
  const scale = recipe.servings && servings ? servings / recipe.servings : 1;
  const ratings = rows(view, 'ratings').filter((r) => r.recipeId === recipe.id);
  const mine = ratings.find((r) => r.userId === me.id);
  const notes = rows(view, 'notes').filter((n) => n.recipeId === recipe.id && (n.userId === me.id || n.shared));
  const parent = recipe.adaptedFromId ? view.recipes.get(recipe.adaptedFromId) : null;

  const rate = async (rating: Rating) => {
    await send('entity.upsert', { entity: 'ratings', id: mine?.id ?? uuid(), fields: { recipeId: recipe.id, rating } }, 0);
  };
  const addMissing = async () => {
    for (const m of avail.missing) await addToShoppingList(m.name || m.text, { recipeId: recipe.id });
  };
  const addNote = async (shared: boolean) => {
    if (!noteText.trim()) return;
    await send('entity.upsert', { entity: 'notes', id: uuid(), fields: { recipeId: recipe.id, text: noteText.trim(), shared } }, 0);
    setNoteText('');
  };
  const remove = async () => {
    if (!(await ask(`Delete ${recipe.title}?`, { ok: 'Delete', danger: true, body: <p>Planned meals that use it keep their name.</p> }))) return;
    await send('entity.delete', { entity: 'recipes', id: recipe.id });
    nav('/recipes', { replace: true });
  };

  return (
    <>
      <TopBar
        title={recipe.title}
        back
        actions={
          <>
            <button className="icon-btn" aria-label={recipe.favourite ? 'Remove from favourites' : 'Add to favourites'} onClick={() => send('entity.upsert', { entity: 'recipes', id: recipe.id, fields: { favourite: !recipe.favourite } }, 0)}>
              <Icon name="heart" style={{ color: recipe.favourite ? 'var(--accent)' : undefined, fill: recipe.favourite ? 'var(--accent)' : 'none' }} />
            </button>
            <Link className="icon-btn" to={`/recipes/${recipe.id}/edit`} aria-label="Edit recipe">
              <Icon name="edit" />
            </Link>
          </>
        }
      />
      <div className="page">
        {recipeImage(recipe) && <img className="hero" src={recipeImage(recipe)!} alt="" />}
        {recipe.description && <p className="soft">{recipe.description}</p>}
        <div className="row wrap small">
          {recipe.prepMinutes ? <span className="badge">Prep {recipe.prepMinutes} min</span> : null}
          {recipe.cookMinutes ? <span className="badge">Cook {recipe.cookMinutes} min</span> : null}
          {recipe.cuisine && <span className="badge">{recipe.cuisine}</span>}
          {recipe.batchFriendly && <span className="badge ok">Batch friendly</span>}
          {recipe.aiGenerated && <span className="badge outline">Suggested by the assistant</span>}
        </div>
        {parent && (
          <p className="small soft">
            Adapted from <Link to={`/recipes/${parent.id}`}>{parent.title}</Link>
            {recipe.adaptationNote ? `: ${recipe.adaptationNote}` : ''}
          </p>
        )}

        {hits.length > 0 && (
          <div className={`card ${hits.some((h) => h.hard) ? 'bad' : 'warn'} stack`}>
            {hits.map((h, i) => {
              const who = h.exclusion.userId ? members.find((m) => m.id === h.exclusion.userId)?.displayName ?? 'Someone' : 'The household';
              const sugg = suggestionsFor(h.exclusion.term);
              return (
                <div key={i} className="small">
                  <strong>{h.ingredient.name || h.ingredient.text}</strong>: {who} {h.hard ? `can't have ${h.exclusion.term} (${h.exclusion.kind})` : `doesn't like ${h.exclusion.term}`}.
                  {sugg.length > 0 && <> Try {sugg.join(' or ')}.</>}
                </div>
              );
            })}
            <button className="btn secondary sm" onClick={() => setAdaptOpen(true)}>
              Save an adapted version
            </button>
          </div>
        )}

        <div className="row wrap">
          <Link className="btn accent" to={`/recipes/${recipe.id}/cook`}>
            <Icon name="flame" size={20} /> Cook now
          </Link>
          <button className="btn secondary" onClick={() => setPlanOpen(true)}>
            <Icon name="calendar" size={20} /> Plan it
          </button>
          <Link className="btn secondary" to={`/planner/batch?recipe=${recipe.id}`}>
            <Icon name="pot" size={20} /> Batch cook
          </Link>
        </div>

        <section className="stack">
          <div className="section-title">
            <h2>Ingredients</h2>
            {recipe.servings && (
              <div className="row small">
                <span className="soft">Serves</span>
                <Stepper value={servings ?? recipe.servings} onChange={(v) => setServings(Math.max(1, v))} min={1} label="Servings" />
              </div>
            )}
          </div>
          <div className="list">
            {avail.matches.map(({ ingredient: ing, available }) => (
              <div key={ing.id} className="item" style={{ minHeight: 48 }}>
                <span className={`tickbox ${available ? 'on' : ''}`} aria-label={available ? 'In stock' : 'Not in stock'} role="img">
                  {available && <Icon name="check" size={16} />}
                </span>
                <span className="grow">
                  {scaleText(ing, scale)}
                  {ing.optional && <span className="soft small"> (optional)</span>}
                </span>
              </div>
            ))}
          </div>
          <p className="tiny soft">A tick means you have some in stock. Mise doesn't check you have enough.</p>
          {avail.missing.length > 0 && (
            <button className="btn secondary" onClick={addMissing}>
              <Icon name="cart" size={18} /> Add {avail.missing.length} missing to the list
            </button>
          )}
        </section>

        <section className="stack">
          <h2>Method</h2>
          <ol className="stack" style={{ paddingLeft: 22, margin: 0 }}>
            {recipe.steps.map((s) => (
              <li key={s.id} style={{ paddingLeft: 4 }}>
                {s.text}
              </li>
            ))}
          </ol>
          {recipe.sourceUrl && (
            <p className="small soft">
              From{' '}
              <a href={recipe.sourceUrl} target="_blank" rel="noreferrer">
                {recipe.sourceName ?? new URL(recipe.sourceUrl).hostname}
              </a>
            </p>
          )}
        </section>

        <section className="stack">
          <h2>How was it?</h2>
          <div className="chips">
            {(Object.keys(RATING_LABEL) as Rating[]).map((r) => (
              <button key={r} className={`chip ${mine?.rating === r ? 'on' : ''}`} onClick={() => rate(r)}>
                {RATING_LABEL[r]}
              </button>
            ))}
          </div>
          {ratings
            .filter((r) => r.userId !== me.id)
            .map((r) => (
              <p key={r.id} className="small soft">
                {members.find((m) => m.id === r.userId)?.displayName ?? 'Someone'}: {RATING_LABEL[r.rating]}
              </p>
            ))}
        </section>

        <section className="stack">
          <h2>Notes</h2>
          {notes.map((n) => (
            <div key={n.id} className="card flat small row">
              <div className="grow">
                {n.text}
                <div className="tiny soft">
                  {n.userId === me.id ? 'You' : members.find((m) => m.id === n.userId)?.displayName}
                  {n.shared ? ' · shared' : ' · only you'}
                </div>
              </div>
              {n.userId === me.id && (
                <button className="icon-btn" aria-label="Delete note" onClick={() => send('entity.delete', { entity: 'notes', id: n.id })}>
                  <Icon name="trash" size={18} />
                </button>
              )}
            </div>
          ))}
          <textarea className="input" placeholder="Add a note, e.g. “needs more garlic”" value={noteText} onChange={(e) => setNoteText(e.target.value)} style={{ minHeight: 70 }} aria-label="Note" />
          {noteText.trim() && (
            <div className="grid2">
              <button className="btn secondary sm" onClick={() => addNote(false)}>
                Just for me
              </button>
              <button className="btn sm" onClick={() => addNote(true)}>
                Share
              </button>
            </div>
          )}
        </section>

        <div className="row">
          <button className="btn ghost" onClick={() => setAdaptOpen(true)}>
            Adapt
          </button>
          <button className="btn ghost" onClick={remove}>
            <Icon name="trash" size={18} /> Delete
          </button>
        </div>
      </div>
      <PlanSheet open={planOpen} onClose={() => setPlanOpen(false)} recipe={recipe} />
      <AdaptSheet open={adaptOpen} onClose={() => setAdaptOpen(false)} recipe={recipe} />
      {confirmNode}
    </>
  );
}

function scaleText(ing: RecipeIngredient, scale: number) {
  if (scale === 1 || ing.quantity === null) return ing.text;
  const q = Math.round(ing.quantity * scale * 100) / 100;
  return `${q}${ing.unit ? (ing.unit.length <= 2 ? ing.unit : ` ${ing.unit}`) : ''} ${ing.name}`;
}

function PlanSheet({ open, onClose, recipe }: { open: boolean; onClose: () => void; recipe: Recipe }) {
  const [date, setDate] = useState(todayISO());
  const [slot, setSlot] = useState<MealSlot>('dinner');
  const go = async () => {
    await send('entity.upsert', { entity: 'meals', id: uuid(), fields: { date, slot, kind: 'recipe', recipeId: recipe.id, title: recipe.title, servings: recipe.servings } }, 0);
    notify(`Planned for ${new Date(`${date}T12:00`).toLocaleDateString('en-GB', { weekday: 'long' })}`);
    onClose();
  };
  return (
    <Sheet open={open} onClose={onClose} title="Plan this meal">
      <Field label="Day">
        <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <Seg
        value={slot}
        onChange={setSlot}
        options={[
          ['breakfast', 'Breakfast'],
          ['lunch', 'Lunch'],
          ['dinner', 'Dinner'],
        ]}
        label="Meal"
      />
      <button className="btn block" onClick={go}>
        Add to planner
      </button>
    </Sheet>
  );
}

function AdaptSheet({ open, onClose, recipe }: { open: boolean; onClose: () => void; recipe: Recipe }) {
  const nav = useNavigate();
  const [note, setNote] = useState('');
  const go = async () => {
    const id = uuid();
    const { id: _i, householdId: _h, version: _v, createdAt: _c, updatedAt: _u, deleted: _d, lastCookedAt: _l, ...fields } = recipe;
    await send('entity.upsert', {
      entity: 'recipes',
      id,
      fields: { ...fields, title: `${recipe.title} (adapted)`, adaptedFromId: recipe.id, adaptationNote: note || null, favourite: false, ingredients: recipe.ingredients.map((i) => ({ ...i, id: uuid() })), steps: recipe.steps.map((s) => ({ ...s, id: uuid() })) },
    }, 0);
    onClose();
    nav(`/recipes/${id}/edit`);
  };
  return (
    <Sheet open={open} onClose={onClose} title="Adapt this recipe">
      <p className="small soft">Makes a copy you can change, and keeps the original as it is.</p>
      <Field label="What's different?">
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. No turmeric, extra veg" />
      </Field>
      <button className="btn block" onClick={go}>
        Make a copy and edit it
      </button>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* Edit                                                                 */
/* ------------------------------------------------------------------ */

const TIMER_RE = /(\d+(?:[.,]\d+)?)\s*(?:-|to)?\s*(?:\d+\s*)?(hours?|hrs?|minutes?|mins?|seconds?|secs?)\b/i;

export function timerFromText(text: string): number | null {
  const m = text.match(TIMER_RE);
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  const u = m[2].toLowerCase();
  const secs = u.startsWith('h') ? n * 3600 : u.startsWith('m') ? n * 60 : n;
  return secs > 0 && secs <= 86400 ? Math.round(secs) : null;
}

export function ingredientsFromLines(lines: string[], previous: RecipeIngredient[] = []): RecipeIngredient[] {
  return lines
    .map((l) => l.trim())
    .filter(Boolean)
    .map((text) => {
      const prev = previous.find((p) => p.text === text);
      if (prev) return prev;
      const p = parseIngredientLine(text.replace(/\s*\(optional\)\s*$/i, ''));
      return { id: uuid(), text, quantity: p.quantity, unit: p.unit, name: p.name, foodId: null, optional: /\(optional\)\s*$/i.test(text) || /^optional:/i.test(text) };
    });
}

export function stepsFromLines(lines: string[], previous: RecipeStep[] = []): RecipeStep[] {
  return lines
    .map((l) => l.trim().replace(/^\d+[.)]\s*/, ''))
    .filter(Boolean)
    .map((text) => previous.find((p) => p.text === text) ?? { id: uuid(), text, timerSeconds: timerFromText(text) });
}

export function RecipeEdit() {
  const { id } = useParams();
  const view = useView();
  const nav = useNavigate();
  const existing = id ? view.recipes.get(id) : undefined;
  const routeState = useLocation().state as { draft?: unknown } | null;
  const draft = (routeState?.draft ?? null) as Partial<Recipe> & { ingredientsText?: string[]; stepsText?: string[] } | null;
  const src = existing ?? draft;
  const [title, setTitle] = useState(src?.title ?? '');
  const [description, setDescription] = useState(src?.description ?? '');
  const [ingredients, setIngredients] = useState((existing?.ingredients.map((i) => i.text) ?? draft?.ingredientsText ?? []).join('\n'));
  const [steps, setSteps] = useState((existing?.steps.map((s) => s.text) ?? draft?.stepsText ?? []).join('\n\n'));
  const [servings, setServings] = useState(src?.servings ? String(src.servings) : '');
  const [prep, setPrep] = useState(src?.prepMinutes ? String(src.prepMinutes) : '');
  const [cook, setCook] = useState(src?.cookMinutes ? String(src.cookMinutes) : '');
  const [cuisine, setCuisine] = useState(src?.cuisine ?? '');
  const [categories, setCategories] = useState((src?.categories ?? []).join(', '));
  const [imageUrl, setImageUrl] = useState(src?.imageUrl ?? '');
  const [batchFriendly, setBatchFriendly] = useState(src?.batchFriendly ?? false);
  const num = (s: string) => (s.trim() ? Math.max(0, Math.round(Number(s))) || null : null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const rid = existing?.id ?? uuid();
    const stepLines = steps.includes('\n\n') ? steps.split(/\n\s*\n/) : steps.split('\n');
    const fields = {
      title: title.trim(),
      description: description.trim() || null,
      ingredients: ingredientsFromLines(ingredients.split('\n'), existing?.ingredients),
      steps: stepsFromLines(stepLines.map((s) => s.replace(/\n/g, ' ')), existing?.steps),
      servings: num(servings),
      prepMinutes: num(prep),
      cookMinutes: num(cook),
      cuisine: cuisine.trim() || null,
      categories: categories.split(',').map((c) => c.trim()).filter(Boolean).slice(0, 20),
      imageUrl: /^https?:\/\//.test(imageUrl.trim()) ? imageUrl.trim() : null,
      batchFriendly,
      ...(existing ? {} : { sourceUrl: draft?.sourceUrl ?? null, sourceName: draft?.sourceName ?? null, aiGenerated: draft?.aiGenerated ?? false }),
    };
    const r = await send('entity.upsert', { entity: 'recipes', id: rid, fields }, 3000);
    if (r && !r.ok) return notify(r.error ?? 'Could not save', 'error');
    nav(`/recipes/${rid}`, { replace: true });
  };

  return (
    <>
      <TopBar title={existing ? 'Edit recipe' : 'New recipe'} back />
      <form className="page" onSubmit={save}>
        <Field label="Title">
          <input className="input" required maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Description">
          <textarea className="input" style={{ minHeight: 70 }} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="grid2">
          <Field label="Serves">
            <input className="input" inputMode="numeric" value={servings} onChange={(e) => setServings(e.target.value)} />
          </Field>
          <Field label="Cuisine">
            <input className="input" value={cuisine} onChange={(e) => setCuisine(e.target.value)} />
          </Field>
          <Field label="Prep (min)">
            <input className="input" inputMode="numeric" value={prep} onChange={(e) => setPrep(e.target.value)} />
          </Field>
          <Field label="Cook (min)">
            <input className="input" inputMode="numeric" value={cook} onChange={(e) => setCook(e.target.value)} />
          </Field>
        </div>
        <Field label="Ingredients" hint="One per line, e.g. “400g chopped tomatoes”. Add “(optional)” at the end if it's optional.">
          <textarea className="input" style={{ minHeight: 180 }} value={ingredients} onChange={(e) => setIngredients(e.target.value)} />
        </Field>
        <Field label="Method" hint="Leave a blank line between steps. Times like “simmer for 20 minutes” become timers in cooking mode.">
          <textarea className="input" style={{ minHeight: 220 }} value={steps} onChange={(e) => setSteps(e.target.value)} />
        </Field>
        <Field label="Tags" hint="Separate with commas.">
          <input className="input" value={categories} onChange={(e) => setCategories(e.target.value)} placeholder="Quick, Veggie" />
        </Field>
        <Field label="Photo link">
          <input className="input" type="url" value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} placeholder="https://" />
        </Field>
        <label className="check">
          <input type="checkbox" checked={batchFriendly} onChange={(e) => setBatchFriendly(e.target.checked)} />
          <span>Good for batch cooking and freezing</span>
        </label>
        <button className="btn block">Save recipe</button>
      </form>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Import                                                               */
/* ------------------------------------------------------------------ */

interface RecipeDraft {
  title: string;
  description: string | null;
  ingredients: string[];
  steps: string[];
  prepMinutes: number | null;
  cookMinutes: number | null;
  servings: number | null;
  cuisine: string | null;
  categories: string[];
  sourceUrl: string | null;
  sourceName: string | null;
  imageUrl: string | null;
}

export function RecipeImport() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [mode, setMode] = useState<'url' | 'text'>(params.get('text') && !params.get('url') ? 'text' : 'url');
  const [url, setUrl] = useState(params.get('url') ?? '');
  const [text, setText] = useState(params.get('text') ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const auto = useRef(false);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = mode === 'url' ? await api<{ draft: RecipeDraft }>('/api/recipes/import-url', { body: { url: url.trim() } }) : await api<{ draft: RecipeDraft }>('/api/recipes/parse-text', { body: { text } });
      const d = r.draft;
      nav('/recipes/new', { state: { draft: { ...d, ingredientsText: d.ingredients, stepsText: d.steps } } });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!auto.current && params.get('url')) {
      auto.current = true;
      void run();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <TopBar title="Import a recipe" back />
      <div className="page">
        <Seg
          value={mode}
          onChange={setMode}
          options={[
            ['url', 'From a link'],
            ['text', 'Paste text'],
          ]}
        />
        {mode === 'url' ? (
          <Field label="Recipe page link" hint="Works with most recipe sites. You can also share a page to Mise from Chrome.">
            <input className="input" type="url" inputMode="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
          </Field>
        ) : (
          <Field label="Recipe text" hint="Paste the whole recipe. Mise looks for the ingredients and method headings.">
            <textarea className="input" style={{ minHeight: 260 }} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
        )}
        {error && <p className="card bad small" role="alert">{error}</p>}
        <button className="btn block" disabled={busy || (mode === 'url' ? !/^https?:\/\//.test(url.trim()) : text.trim().length < 10)} onClick={run}>
          {busy ? 'Reading…' : 'Continue'}
        </button>
        <p className="tiny soft">You'll check everything before it's saved.</p>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Cooking mode                                                         */
/* ------------------------------------------------------------------ */

interface Timer {
  id: string;
  label: string;
  endsAt: number;
  pausedLeft: number | null;
}

export function CookMode() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const mealId = params.get('meal');
  const view = useView();
  const nav = useNavigate();
  const recipe = view.recipes.get(id!);
  const [i, setI] = useState(0);
  const [timers, setTimers] = useState<Timer[]>([]);
  const [now, setNow] = useState(Date.now());
  const [showIng, setShowIng] = useState(false);
  const [finish, setFinish] = useState(false);
  useWakeLock(true);

  useEffect(() => {
    if (!recipe) return;
    void api('/api/cooking-state', { body: { active: true, recipe: recipe.title } }).catch(() => undefined);
    return () => void api('/api/cooking-state', { body: { active: false, recipe: null } }).catch(() => undefined);
  }, [recipe?.id]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    for (const t of timers) {
      if (t.pausedLeft === null && t.endsAt <= now && t.endsAt > now - 600) {
        navigator.vibrate?.([300, 150, 300, 150, 300]);
        beep();
      }
    }
  }, [now, timers]);

  if (!recipe) return null;
  const step = recipe.steps[i];
  const last = i >= recipe.steps.length - 1;
  const startTimer = (secs: number, label: string) => setTimers((t) => [...t, { id: uuid(), label, endsAt: Date.now() + secs * 1000, pausedLeft: null }]);
  const left = (t: Timer) => (t.pausedLeft ?? Math.max(0, t.endsAt - now)) / 1000;

  return (
    <div className="cook">
      <header className="topbar">
        <button className="icon-btn" aria-label="Leave cooking mode" onClick={() => nav(`/recipes/${recipe.id}`)}>
          <Icon name="close" />
        </button>
        <h1 style={{ fontSize: 18 }}>{recipe.title}</h1>
        <button className="btn secondary sm" onClick={() => setShowIng(true)}>
          Ingredients
        </button>
      </header>
      <div className="page grow" style={{ overflowY: 'auto', width: '100%' }}>
        <div className="small soft strong">
          Step {i + 1} of {recipe.steps.length || 1}
        </div>
        <div className="progress">
          <div style={{ width: `${((i + 1) / Math.max(1, recipe.steps.length)) * 100}%` }} />
        </div>
        <p className="step-text">{step?.text ?? 'No method written for this recipe.'}</p>
        {step?.timerSeconds && (
          <button className="btn secondary" onClick={() => startTimer(step.timerSeconds!, `Step ${i + 1}`)}>
            <Icon name="clock" size={20} /> Start a {fmtDuration(step.timerSeconds)} timer
          </button>
        )}
        {timers.map((t) => {
          const l = left(t);
          return (
            <div key={t.id} className={`card row ${l <= 0 ? 'warn' : ''}`}>
              <div className="grow">
                <div className="small soft">{t.label}</div>
                <div className="timer" role="timer" aria-live={l <= 0 ? 'assertive' : 'off'}>
                  {l <= 0 ? 'Done!' : fmtClock(l)}
                </div>
              </div>
              {l > 0 && (
                <button
                  className="icon-btn filled"
                  aria-label={t.pausedLeft !== null ? 'Resume' : 'Pause'}
                  onClick={() => setTimers((ts) => ts.map((x) => (x.id !== t.id ? x : x.pausedLeft !== null ? { ...x, endsAt: Date.now() + x.pausedLeft, pausedLeft: null } : { ...x, pausedLeft: x.endsAt - Date.now() })))}
                >
                  <Icon name={t.pausedLeft !== null ? 'play' : 'pause'} />
                </button>
              )}
              <button className="icon-btn" aria-label="Remove timer" onClick={() => setTimers((ts) => ts.filter((x) => x.id !== t.id))}>
                <Icon name="close" />
              </button>
            </div>
          );
        })}
        <div className="row">
          {[5, 10, 20].map((m) => (
            <button key={m} className="chip" onClick={() => startTimer(m * 60, `${m} min timer`)}>
              + {m} min
            </button>
          ))}
        </div>
      </div>
      <footer className="row" style={{ padding: '12px 16px calc(12px + env(safe-area-inset-bottom))', gap: 12, maxWidth: 640, margin: '0 auto', width: '100%' }}>
        <button className="btn secondary grow" style={{ minHeight: 56 }} disabled={i === 0} onClick={() => setI(i - 1)}>
          Back
        </button>
        {last ? (
          <button className="btn accent grow" style={{ minHeight: 56 }} onClick={() => setFinish(true)}>
            Finished
          </button>
        ) : (
          <button className="btn grow" style={{ minHeight: 56 }} onClick={() => setI(i + 1)}>
            Next step
          </button>
        )}
      </footer>
      <Sheet open={showIng} onClose={() => setShowIng(false)} title="Ingredients">
        <ul className="stack" style={{ margin: 0, paddingLeft: 20 }}>
          {recipe.ingredients.map((x) => (
            <li key={x.id}>{x.text}</li>
          ))}
        </ul>
      </Sheet>
      <Sheet open={finish} onClose={() => setFinish(false)} title="All done">
        <UseIngredients recipe={recipe} mealId={mealId} onDone={() => nav(`/recipes/${recipe.id}`, { replace: true })} />
      </Sheet>
    </div>
  );
}

/** After cooking: choose which stock was used. Nothing is deducted without a tap. */
export function UseIngredients({ recipe, mealId, onDone }: { recipe: Recipe; mealId: string | null; onDone: () => void }) {
  const stock = useStock();
  const view = useView();
  const avail = useMemo(() => ingredientAvailability(recipe, stock), [recipe, stock]);
  const options = useMemo(() => {
    const out: { key: string; label: string; batchId: string; staple: boolean; current: number | null }[] = [];
    for (const m of avail.matches) {
      if (!m.available) continue;
      const s = stock.find((x) => m.products.some((p) => p.id === x.product.id) && x.total > 0);
      const b = s?.batches.find((x) => x.openedAt) ?? s?.batches[0];
      if (!s || !b) continue;
      const staple = !!(s.product.foodId && view.foods.get(s.product.foodId)?.isStaple);
      out.push({ key: m.ingredient.id, label: `${m.ingredient.name || m.ingredient.text} (${s.product.name})`, batchId: b.id, staple, current: b.remainingPercent });
    }
    return out;
  }, [avail, stock, view.foods]);
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [left, setLeft] = useState<Record<string, number>>({});
  const save = async (made: boolean) => {
    const sel = options.filter((o) => chosen[o.key]);
    const deductions = sel.filter((o) => !o.staple).map((o) => ({ batchId: o.batchId, delta: -1 }));
    const remaining = sel.filter((o) => o.staple).map((o) => ({ batchId: o.batchId, remainingPercent: left[o.key] ?? Math.max(0, (o.current ?? 100) - 25) }));
    if (mealId) {
      await send('meal.confirm', { mealId, outcome: made ? 'made' : 'skipped', deductions, remaining }, 0);
    } else {
      for (const d of deductions) await send('stock.adjust', { batchId: d.batchId, delta: d.delta, reason: 'used' }, 0);
      for (const r of remaining) await send('stock.setRemaining', r, 0);
    }
    notify(sel.length ? 'Stock updated' : 'Enjoy!');
    onDone();
  };
  return (
    <>
      {options.length ? (
        <>
          <p className="small soft">Tick anything you used up, so stock stays right. Staples ask what's left.</p>
          <div className="list">
            {options.map((o) => (
              <div key={o.key} className="item" style={{ flexWrap: 'wrap' }}>
                <label className="check grow">
                  <input type="checkbox" checked={!!chosen[o.key]} onChange={(e) => setChosen({ ...chosen, [o.key]: e.target.checked })} />
                  <span>{o.label}</span>
                </label>
                {o.staple && chosen[o.key] && (
                  <div className="row wrap" style={{ width: '100%' }}>
                    <span className="small soft">Left:</span>
                    {[75, 50, 25, 0].map((p) => (
                      <button key={p} className={`chip ${(left[o.key] ?? Math.max(0, (o.current ?? 100) - 25)) === p ? 'on' : ''}`} onClick={() => setLeft({ ...left, [o.key]: p })}>
                        {p === 0 ? 'Finished' : `${p}%`}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      ) : (
        <p className="soft">Nothing from stock to update.</p>
      )}
      <button className="btn block" onClick={() => save(true)}>
        Save
      </button>
    </>
  );
}

function fmtClock(s: number) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(sec).padStart(2, '0')}`;
}
function fmtDuration(s: number) {
  return s >= 3600 ? `${Math.round((s / 3600) * 10) / 10} hour` : s >= 60 ? `${Math.round(s / 60)} minute` : `${s} second`;
}
let audio: AudioContext | null = null;
function beep() {
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = 880;
    g.gain.value = 0.15;
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + 0.25);
  } catch {
    /* no audio */
  }
}
