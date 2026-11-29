import Anthropic from '@anthropic-ai/sdk';
import { checkExclusions, todayISO, type Exclusion } from '@mise/shared';
import type { DB } from '../db/index.js';
import { AppError } from '../lib/errors.js';
import { HouseholdData } from './household.js';
import { getIntegrations } from './settings.js';

/**
 * The kitchen assistant. It can read household data through narrow tools
 * and can only *propose* changes: proposals come back to the app, where a
 * person confirms them and the app issues normal commands. AI never writes.
 */

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export type Proposal =
  | { kind: 'shopping_items'; items: { text: string; quantity: number }[]; reason: string }
  | {
      kind: 'recipe';
      recipe: { title: string; description: string; servings: number | null; prepMinutes: number | null; cookMinutes: number | null; ingredients: string[]; steps: string[] };
      exclusionHits: { term: string; ingredient: string; hard: boolean }[];
    }
  | { kind: 'meal'; date: string; slot: 'breakfast' | 'lunch' | 'dinner'; title: string; recipeId: string | null };

export interface ChatResult {
  reply: string;
  proposals: Proposal[];
  model: string;
  provider: string;
}

const SYSTEM = `You are the kitchen assistant inside Mise, a household food app used by two people in the UK.
Answer using the household's own data, which you read through the tools. Keep answers short and practical, in British English.
You cannot change anything yourself. To suggest shopping additions, a recipe, or a planned meal, call the matching propose_ tool; the person will confirm it in the app.
Never present an estimated date as a printed use-by date. If data is missing, say so instead of guessing.
Respect the household's exclusions: hard exclusions (allergy, intolerance, exclusion) must not appear in recipes you propose; dislikes should be avoided where possible.
Do not give medical or food-safety advice beyond what the app shows; point to the label or UK Food Standards Agency guidance.`;

const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'search_stock',
    description: 'Find food currently in stock, with quantities, locations and the soonest date. Omit query to list everything in stock.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'expiring_soon',
    description: 'List stock whose date is today, within the given number of days, or already past.',
    input_schema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 14 } }, additionalProperties: false },
  },
  {
    name: 'shopping_list',
    description: 'Items currently on the main shopping list.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'meal_plan',
    description: 'Planned meals between two dates (YYYY-MM-DD). Empty days are intentional.',
    input_schema: {
      type: 'object',
      properties: { from: { type: 'string' }, to: { type: 'string' } },
      required: ['from', 'to'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_recipes',
    description: "Search the household cookbook. Returns each recipe's ingredient availability against stock and when it was last cooked.",
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'household_preferences',
    description: 'Exclusions, allergies and dislikes, household-wide and per person.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'recent_meals',
    description: 'Meals actually cooked in the last three weeks, to vary suggestions.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'budget_status',
    description: "This month's food spend against the budget. Spending figures only include confirmed or labelled-estimated purchases.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'propose_shopping_items',
    description: 'Suggest items to add to the shopping list. The person confirms before anything is added.',
    input_schema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: { type: 'object', properties: { text: { type: 'string' }, quantity: { type: 'number' } }, required: ['text', 'quantity'], additionalProperties: false },
        },
        reason: { type: 'string' },
      },
      required: ['items', 'reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_recipe',
    description: 'Propose a new recipe. It will be clearly labelled as AI-generated and saved only if the person accepts it.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        servings: { type: 'integer' },
        prep_minutes: { type: 'integer' },
        cook_minutes: { type: 'integer' },
        ingredients: { type: 'array', items: { type: 'string' } },
        steps: { type: 'array', items: { type: 'string' } },
      },
      required: ['title', 'description', 'ingredients', 'steps'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_meal',
    description: 'Propose putting a meal on the planner. The person confirms before it is planned.',
    input_schema: {
      type: 'object',
      properties: {
        date: { type: 'string' },
        slot: { type: 'string', enum: ['breakfast', 'lunch', 'dinner'] },
        title: { type: 'string' },
        recipe_id: { type: 'string' },
      },
      required: ['date', 'slot', 'title'],
      additionalProperties: false,
    },
  },
];

type ToolInput = Record<string, unknown>;

async function runTool(data: HouseholdData, name: string, input: ToolInput, proposals: Proposal[], exclusions: Exclusion[]): Promise<unknown> {
  switch (name) {
    case 'search_stock':
      return data.searchStock(typeof input.query === 'string' ? input.query : undefined);
    case 'expiring_soon':
      return data.expiring(typeof input.days === 'number' ? input.days : 3);
    case 'shopping_list':
      return (await data.shoppingItems()).map((i) => ({ text: i.text, quantity: i.quantity, state: i.state }));
    case 'meal_plan': {
      const meals = await data.meals(String(input.from), String(input.to));
      return meals.map((m) => ({ date: m.date, slot: m.slot, title: m.title, kind: m.kind, shared: m.forUserId === null, status: m.confirmation }));
    }
    case 'search_recipes':
      return data.searchRecipes(typeof input.query === 'string' ? input.query : undefined);
    case 'household_preferences':
      return exclusions.map((e) => ({ term: e.term, kind: e.kind, scope: e.userId ? 'one person' : 'household' }));
    case 'recent_meals':
      return data.recentMeals();
    case 'budget_status': {
      const b = await data.budget();
      return { month: b.month, budget: b.budget, spent: b.spent, estimated_part: b.estimated, forecast: b.forecast };
    }
    case 'propose_shopping_items': {
      const items = Array.isArray(input.items) ? (input.items as { text: string; quantity: number }[]) : [];
      proposals.push({ kind: 'shopping_items', items: items.slice(0, 30), reason: String(input.reason ?? '') });
      return { status: 'shown to the person for confirmation' };
    }
    case 'propose_recipe': {
      const ingredients = (input.ingredients as string[]) ?? [];
      const hits = checkExclusions(
        { ingredients: ingredients.map((t) => ({ id: '', text: t, name: t, quantity: null, unit: null, foodId: null, optional: false })) },
        exclusions,
      );
      proposals.push({
        kind: 'recipe',
        recipe: {
          title: String(input.title),
          description: String(input.description ?? ''),
          servings: typeof input.servings === 'number' ? input.servings : null,
          prepMinutes: typeof input.prep_minutes === 'number' ? input.prep_minutes : null,
          cookMinutes: typeof input.cook_minutes === 'number' ? input.cook_minutes : null,
          ingredients,
          steps: (input.steps as string[]) ?? [],
        },
        exclusionHits: hits.map((h) => ({ term: h.exclusion.term, ingredient: h.ingredient.text, hard: h.hard })),
      });
      return hits.length
        ? { status: 'shown, but it contains excluded ingredients', excluded: hits.map((h) => h.exclusion.term) }
        : { status: 'shown to the person for confirmation' };
    }
    case 'propose_meal': {
      const slot = ['breakfast', 'lunch', 'dinner'].includes(String(input.slot)) ? (input.slot as 'dinner') : 'dinner';
      proposals.push({ kind: 'meal', date: String(input.date), slot, title: String(input.title), recipeId: typeof input.recipe_id === 'string' ? input.recipe_id : null });
      return { status: 'shown to the person for confirmation' };
    }
    default:
      throw new Error(`Unknown tool ${name}`);
  }
}

export async function chat(db: DB, householdId: string, history: ChatTurn[], userName: string): Promise<ChatResult> {
  const settings = await getIntegrations(db, householdId, true);
  if (!settings.ai.enabled) throw new AppError('ai_disabled', 'The assistant is turned off. An admin can turn it on in Settings → Integrations.', 400);
  if (!settings.ai.apiKey && settings.ai.provider === 'anthropic') throw new AppError('ai_not_configured', 'Add an API key in Settings → Integrations to use the assistant.', 400);
  const data = new HouseholdData(db, householdId);
  const exclusions = await data.exclusions();
  const proposals: Proposal[] = [];
  const context = `Today is ${todayISO()}. You are talking to ${userName}.`;
  const trimmed = history.slice(-20);

  if (settings.ai.provider === 'openai_compatible') {
    return chatOpenAICompatible(settings.ai, trimmed, context, data, proposals, exclusions);
  }

  const client = new Anthropic({ apiKey: settings.ai.apiKey, maxRetries: 2, timeout: 120_000 });
  const model = settings.ai.model || 'claude-opus-5-5';
  const messages: Anthropic.Beta.BetaMessageParam[] = trimmed.map((t) => ({ role: t.role, content: t.content }));

  for (let i = 0; i < 8; i++) {
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await client.beta.messages.create({
        model,
        max_tokens: 16000,
        system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }, { type: 'text', text: context }],
        tools: TOOLS,
        messages,
        output_config: { effort: 'low' },
        // Server-side fallback if the model declines a request.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      } as Anthropic.Beta.MessageCreateParamsNonStreaming);
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) throw new AppError('ai_auth', 'The AI provider rejected the API key', 502);
      if (e instanceof Anthropic.RateLimitError) throw new AppError('ai_rate_limited', 'The AI provider is rate limiting; try again shortly', 503);
      if (e instanceof Anthropic.APIError) throw new AppError('ai_error', `The AI provider returned an error (${e.status ?? 'network'})`, 502);
      throw e;
    }
    if (response.stop_reason === 'refusal') {
      return { reply: "Sorry, I can't help with that one.", proposals, model: response.model, provider: 'anthropic' };
    }
    messages.push({ role: 'assistant', content: response.content as Anthropic.Beta.BetaContentBlockParam[] });
    if (response.stop_reason === 'pause_turn') continue;
    const toolUses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (response.stop_reason !== 'tool_use' || toolUses.length === 0) {
      const text = response.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();
      return { reply: text || 'Done.', proposals, model: response.model, provider: 'anthropic' };
    }
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const tu of toolUses) {
      try {
        const out = await runTool(data, tu.name, (tu.input ?? {}) as ToolInput, proposals, exclusions);
        results.push({ type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(out) });
      } catch (e) {
        results.push({ type: 'tool_result', tool_use_id: tu.id, content: String((e as Error).message), is_error: true });
      }
    }
    messages.push({ role: 'user', content: results });
  }
  return { reply: 'That took too many steps. Try asking more specifically.', proposals, model, provider: 'anthropic' };
}

/**
 * Optional provider for a self-hosted model server that speaks the common
 * chat-completions format (for example Ollama), so data can stay in the house.
 */
async function chatOpenAICompatible(
  ai: { baseUrl: string; model: string; apiKey?: string },
  history: ChatTurn[],
  context: string,
  data: HouseholdData,
  proposals: Proposal[],
  exclusions: Exclusion[],
): Promise<ChatResult> {
  if (!ai.baseUrl) throw new AppError('ai_not_configured', 'Set the base URL of your model server in Settings → Integrations.', 400);
  const url = ai.baseUrl.replace(/\/$/, '') + '/chat/completions';
  const tools = TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  const messages: Record<string, unknown>[] = [{ role: 'system', content: `${SYSTEM}\n${context}` }, ...history];
  for (let i = 0; i < 8; i++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(ai.apiKey ? { Authorization: `Bearer ${ai.apiKey}` } : {}) },
      body: JSON.stringify({ model: ai.model, messages, tools }),
      signal: AbortSignal.timeout(120_000),
    }).catch(() => null);
    if (!res || !res.ok) throw new AppError('ai_error', `The model server returned ${res?.status ?? 'no response'}`, 502);
    const body = (await res.json()) as { choices: { message: { content?: string; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[] };
    const msg = body.choices?.[0]?.message;
    if (!msg) throw new AppError('ai_error', 'Empty response from the model server', 502);
    messages.push(msg as Record<string, unknown>);
    if (!msg.tool_calls?.length) return { reply: msg.content?.trim() || 'Done.', proposals, model: ai.model, provider: 'openai_compatible' };
    for (const call of msg.tool_calls) {
      let input: ToolInput = {};
      try {
        input = JSON.parse(call.function.arguments || '{}');
      } catch {
        input = {};
      }
      let content: string;
      try {
        content = JSON.stringify(await runTool(data, call.function.name, input, proposals, exclusions));
      } catch (e) {
        content = `Error: ${(e as Error).message}`;
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content });
    }
  }
  return { reply: 'That took too many steps.', proposals, model: ai.model, provider: 'openai_compatible' };
}
