import { and, eq } from 'drizzle-orm';
import * as s from '../db/schema.js';
import type { DB } from '../db/index.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';

/**
 * Household settings. Secret values (API keys, tokens) are encrypted at rest
 * and never returned to the browser; only whether they are set.
 */
export interface IntegrationSettings {
  openFoodFacts: { enabled: boolean };
  paperless: { enabled: boolean; url: string; token?: string; deleteAfterImport: boolean };
  ai: { enabled: boolean; provider: 'anthropic' | 'openai_compatible'; model: string; baseUrl: string; apiKey?: string };
  homeAssistant: { enabled: boolean; tokenId: string | null };
  receipts: { retentionDays: number | null };
  budget: { minSaving: number };
  notifications: { mealReminderHour: number };
}

export const DEFAULT_SETTINGS: IntegrationSettings = {
  openFoodFacts: { enabled: true },
  paperless: { enabled: false, url: '', deleteAfterImport: false },
  ai: { enabled: false, provider: 'anthropic', model: 'claude-opus-5-5', baseUrl: '' },
  homeAssistant: { enabled: false, tokenId: null },
  receipts: { retentionDays: 365 },
  budget: { minSaving: 5 },
  notifications: { mealReminderHour: 19 },
};

const SECRET_KEYS = new Set(['paperless.token', 'ai.apiKey']);

export async function getSetting<T>(db: DB, householdId: string, key: string, fallback: T): Promise<T> {
  const [row] = await db.select().from(s.appSettings).where(and(eq(s.appSettings.householdId, householdId), eq(s.appSettings.key, key))).limit(1);
  if (!row) return fallback;
  if (row.secret) {
    try {
      return decryptSecret(String(row.value)) as unknown as T;
    } catch {
      return fallback;
    }
  }
  return row.value as T;
}

export async function setSetting(db: DB, householdId: string, key: string, value: unknown) {
  const secret = SECRET_KEYS.has(key);
  const stored = secret ? (value === null || value === '' ? null : encryptSecret(String(value))) : value;
  if (stored === null && secret) {
    await db.delete(s.appSettings).where(and(eq(s.appSettings.householdId, householdId), eq(s.appSettings.key, key)));
    return;
  }
  await db
    .insert(s.appSettings)
    .values({ householdId, key, value: stored as object, secret })
    .onConflictDoUpdate({ target: [s.appSettings.householdId, s.appSettings.key], set: { value: stored as object, secret, updatedAt: new Date() } });
}

export async function getIntegrations(db: DB, householdId: string, includeSecrets = false): Promise<IntegrationSettings & { secretsSet: Record<string, boolean> }> {
  const base = await getSetting(db, householdId, 'integrations', DEFAULT_SETTINGS);
  const merged: IntegrationSettings = {
    openFoodFacts: { ...DEFAULT_SETTINGS.openFoodFacts, ...base.openFoodFacts },
    paperless: { ...DEFAULT_SETTINGS.paperless, ...base.paperless },
    ai: { ...DEFAULT_SETTINGS.ai, ...base.ai },
    homeAssistant: { ...DEFAULT_SETTINGS.homeAssistant, ...base.homeAssistant },
    receipts: { ...DEFAULT_SETTINGS.receipts, ...base.receipts },
    budget: { ...DEFAULT_SETTINGS.budget, ...base.budget },
    notifications: { ...DEFAULT_SETTINGS.notifications, ...base.notifications },
  };
  const paperlessToken = await getSetting<string | null>(db, householdId, 'paperless.token', null);
  const aiKey = await getSetting<string | null>(db, householdId, 'ai.apiKey', null);
  if (includeSecrets) {
    if (paperlessToken) merged.paperless.token = paperlessToken;
    if (aiKey) merged.ai.apiKey = aiKey;
  }
  return { ...merged, secretsSet: { paperlessToken: !!paperlessToken, aiKey: !!aiKey } };
}
