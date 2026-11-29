import { parseIngredientLine } from './domain.js';

export interface RecipeDraft {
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

/** ISO 8601 duration (PT1H30M) to minutes. */
export function isoDurationToMinutes(s: unknown): number | null {
  if (typeof s !== 'string') return null;
  const m = s.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
  if (!m) return null;
  const mins = Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) + Math.round(Number(m[4] ?? 0) / 60);
  return mins || null;
}

function asArray<T>(v: T | T[] | undefined | null): T[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function textOf(v: unknown): string {
  if (typeof v === 'string') return decodeEntities(v.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  if (v && typeof v === 'object' && 'text' in (v as Record<string, unknown>)) return textOf((v as Record<string, unknown>).text);
  if (v && typeof v === 'object' && 'name' in (v as Record<string, unknown>)) return textOf((v as Record<string, unknown>).name);
  return '';
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)));
}

function flattenSteps(v: unknown): string[] {
  const out: string[] = [];
  for (const s of asArray(v as unknown)) {
    if (typeof s === 'string') {
      out.push(...s.split(/\n+/).map((x) => textOf(x)).filter(Boolean));
    } else if (s && typeof s === 'object') {
      const o = s as Record<string, unknown>;
      if (o['@type'] === 'HowToSection' || o.itemListElement) out.push(...flattenSteps(o.itemListElement));
      else {
        const t = textOf(o.text ?? o.name);
        if (t) out.push(t);
      }
    }
  }
  return out;
}

function findRecipeNode(node: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const r = findRecipeNode(n);
      if (r) return r;
    }
    return null;
  }
  const o = node as Record<string, unknown>;
  const type = asArray(o['@type'] as string | string[]);
  if (type.some((t) => typeof t === 'string' && t.toLowerCase() === 'recipe')) return o;
  if (o['@graph']) return findRecipeNode(o['@graph']);
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object') {
      const r = findRecipeNode(v);
      if (r) return r;
    }
  }
  return null;
}

/** Reads schema.org Recipe data embedded as JSON-LD in a recipe web page. */
export function extractRecipeFromHtml(html: string, url: string | null): RecipeDraft | null {
  const scripts = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const s of scripts) {
    let data: unknown;
    try {
      data = JSON.parse(s[1].trim());
    } catch {
      continue;
    }
    const r = findRecipeNode(data);
    if (!r) continue;
    const image = asArray(r.image as unknown)[0];
    const imageUrl = typeof image === 'string' ? image : image && typeof image === 'object' ? ((image as Record<string, unknown>).url as string) ?? null : null;
    const yieldRaw = asArray(r.recipeYield as unknown).map((y) => String(y))[0];
    const servings = yieldRaw ? Number(yieldRaw.match(/\d+/)?.[0]) || null : null;
    const publisher = r.publisher && typeof r.publisher === 'object' ? textOf((r.publisher as Record<string, unknown>).name) : '';
    let host: string | null = null;
    try {
      host = url ? new URL(url).hostname.replace(/^www\./, '') : null;
    } catch {
      host = null;
    }
    return {
      title: textOf(r.name) || 'Imported recipe',
      description: textOf(r.description) || null,
      ingredients: asArray(r.recipeIngredient as unknown).map(textOf).filter(Boolean),
      steps: flattenSteps(r.recipeInstructions),
      prepMinutes: isoDurationToMinutes(r.prepTime),
      cookMinutes: isoDurationToMinutes(r.cookTime) ?? (isoDurationToMinutes(r.totalTime) && !r.prepTime ? isoDurationToMinutes(r.totalTime) : null),
      servings,
      cuisine: asArray(r.recipeCuisine as unknown).map(textOf)[0] || null,
      categories: asArray(r.recipeCategory as unknown).map(textOf).filter(Boolean).slice(0, 10),
      sourceUrl: url,
      sourceName: publisher || host,
      imageUrl: imageUrl && /^https?:\/\//.test(imageUrl) ? imageUrl : null,
    };
  }
  return null;
}

/** Splits pasted recipe text into ingredients and steps using common headings. */
export function parseRecipeText(text: string): RecipeDraft {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const title = lines.find((l) => l.length > 0) ?? 'Pasted recipe';
  let mode: 'intro' | 'ingredients' | 'steps' = 'intro';
  const ingredients: string[] = [];
  const steps: string[] = [];
  const intro: string[] = [];
  let servings: number | null = null;
  for (const l of lines.slice(1)) {
    if (!l) continue;
    if (/^ingredients?:?$/i.test(l)) {
      mode = 'ingredients';
      continue;
    }
    if (/^(method|instructions|directions|steps|preparation):?$/i.test(l)) {
      mode = 'steps';
      continue;
    }
    const sv = l.match(/^(serves|servings|makes)\s*:?\s*(\d+)/i);
    if (sv) {
      servings = Number(sv[2]);
      continue;
    }
    if (mode === 'ingredients') ingredients.push(l.replace(/^[-•*]\s*/, ''));
    else if (mode === 'steps') steps.push(l.replace(/^(\d+[.)]|step\s*\d+:?)\s*/i, ''));
    else intro.push(l);
  }
  // No headings: guess ingredient lines by leading quantities.
  if (!ingredients.length && !steps.length) {
    for (const l of intro) {
      if (parseIngredientLine(l).quantity !== null && l.length < 80) ingredients.push(l);
      else steps.push(l);
    }
    intro.length = 0;
  }
  return {
    title,
    description: intro.join(' ') || null,
    ingredients,
    steps,
    prepMinutes: null,
    cookMinutes: null,
    servings,
    cuisine: null,
    categories: [],
    sourceUrl: null,
    sourceName: null,
    imageUrl: null,
  };
}
