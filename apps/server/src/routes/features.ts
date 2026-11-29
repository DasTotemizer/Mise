import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { addDays, extractRecipeFromHtml, parseRecipeText, todayISO, ENTITY_NAMES, type EntityName } from '@mise/shared';
import * as s from '../db/schema.js';
import type { DB } from '../db/index.js';
import { config } from '../config.js';
import { systemWrite } from '../commands/index.js';
import { requireAdmin, requireAuth, requireScope, requireUser } from '../lib/auth.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';
import { ENTITY_TABLES, insertRow, publicRow } from '../lib/sync.js';
import { lookupOpenFoodFacts } from '../services/openfoodfacts.js';
import { getIntegrations, getSetting, setSetting } from '../services/settings.js';
import { testConnection } from '../services/paperless.js';
import { chat } from '../services/ai.js';
import { createBackup, listBackups, restoreBackup, uploadsDir, verifyBackupFile, backupDir } from '../services/backup.js';
import { getVapid } from '../services/push.js';
import { enqueue, applyOcrText } from '../jobs/runner.js';
import { safeFetchText } from '../lib/safeFetch.js';

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']);
const MAX_UPLOAD = 15 * 1024 * 1024;

export function featureRoutes(app: FastifyInstance, db: DB) {
  /* ------------------------------ Files ------------------------------ */

  async function saveUpload(req: FastifyRequest, householdId: string, userId: string | null, kind: 'receipt' | 'photo' | 'product' | 'recipe') {
    const file = await req.file({ limits: { fileSize: MAX_UPLOAD, files: 1 } });
    if (!file) throw badRequest('No file was sent');
    if (!ALLOWED_MIME.has(file.mimetype)) throw badRequest('Only JPEG, PNG, WebP, HEIC or PDF files can be uploaded');
    const id = crypto.randomUUID();
    const dir = path.join(uploadsDir(), householdId, kind);
    await fsp.mkdir(dir, { recursive: true });
    const ext = file.mimetype === 'application/pdf' ? 'pdf' : file.mimetype.split('/')[1];
    const dest = path.join(dir, `${id}.${ext}`);
    await pipeline(file.file, fs.createWriteStream(dest));
    if (file.file.truncated) {
      await fsp.rm(dest, { force: true });
      throw badRequest('That file is larger than 15 MB');
    }
    const size = (await fsp.stat(dest)).size;
    await db.insert(s.files).values({ id, householdId, kind, mime: file.mimetype, size, path: dest, createdById: userId });
    return { id, mime: file.mimetype };
  }

  app.post('/api/files', async (req) => {
    const a = requireUser(req);
    const kind = z.enum(['photo', 'product', 'recipe']).parse((req.query as { kind?: string }).kind ?? 'photo');
    return saveUpload(req, a.householdId, a.userId, kind);
  });

  app.get('/api/files/:id', async (req, reply) => {
    const a = requireAuth(req);
    const { id } = req.params as { id: string };
    const [f] = await db
      .select()
      .from(s.files)
      .where(and(eq(s.files.id, id), eq(s.files.householdId, a.householdId), isNull(s.files.deletedAt)))
      .limit(1);
    if (!f) throw notFound('File');
    reply.header('Content-Type', f.mime).header('Cache-Control', 'private, max-age=604800').header('X-Content-Type-Options', 'nosniff');
    return reply.send(fs.createReadStream(f.path));
  });

  /* ----------------------------- Receipts ---------------------------- */

  app.post('/api/receipts', async (req) => {
    const a = requireUser(req);
    const f = await saveUpload(req, a.householdId, a.userId, 'receipt');
    const settings = await getIntegrations(db, a.householdId);
    const id = crypto.randomUUID();
    const retainUntil = settings.receipts.retentionDays ? addDays(todayISO(), settings.receipts.retentionDays) : null;
    await systemWrite(db, a.householdId, a.userId, (ctx) =>
      insertRow(ctx, 'receipts', { id, fileId: f.id, status: 'uploaded', lines: [], retainUntil }),
    );
    await enqueue(db, 'receipt.ocr', { receiptId: id }, a.householdId);
    return { receiptId: id };
  });

  /** Manual fallback: paste receipt text and get the same draft review. */
  app.post('/api/receipts/text', async (req) => {
    const a = requireUser(req);
    const body = z.object({ text: z.string().min(5).max(20000) }).parse(req.body);
    const id = crypto.randomUUID();
    const fileId = crypto.randomUUID();
    await db.insert(s.files).values({ id: fileId, householdId: a.householdId, kind: 'receipt', mime: 'text/plain', size: body.text.length, path: '/dev/null', createdById: a.userId, deletedAt: new Date() });
    await systemWrite(db, a.householdId, a.userId, (ctx) => insertRow(ctx, 'receipts', { id, fileId, status: 'processing', lines: [], ocrProvider: 'pasted text' }));
    await applyOcrText(db, a.householdId, id, body.text);
    return { receiptId: id };
  });

  app.post('/api/receipts/:id/retry', async (req) => {
    const a = requireUser(req);
    const { id } = req.params as { id: string };
    await db.update(s.receipts).set({ externalId: null }).where(and(eq(s.receipts.id, id), eq(s.receipts.householdId, a.householdId)));
    await systemWrite(db, a.householdId, a.userId, async (ctx) => {
      const { updateRow } = await import('../lib/sync.js');
      await updateRow(ctx, 'receipts', id, { status: 'uploaded', error: null });
    });
    await enqueue(db, 'receipt.ocr', { receiptId: id }, a.householdId);
    return { ok: true };
  });

  /* ------------------------------ Barcode ---------------------------- */

  app.get('/api/barcode/:code', async (req) => {
    const a = requireUser(req);
    const { code } = z.object({ code: z.string().regex(/^\d{6,14}$/) }).parse(req.params);
    // 1. The household catalogue (works for anything confirmed before).
    const [own] = await db
      .select()
      .from(s.products)
      .where(and(eq(s.products.householdId, a.householdId), eq(s.products.deleted, false), sql`${s.products.barcodes} @> ${JSON.stringify([code])}::jsonb`))
      .limit(1);
    if (own) return { source: 'household', productId: own.id };
    // 2. Open Food Facts, if enabled.
    const settings = await getIntegrations(db, a.householdId);
    if (!settings.openFoodFacts.enabled) return { source: 'none', lookup: { found: false, confidence: 0, attribution: '', error: 'Online lookup is turned off' } };
    const lookup = await lookupOpenFoodFacts(code);
    return { source: 'openfoodfacts', lookup };
  });

  /* ------------------------------ Recipes ---------------------------- */

  app.post('/api/recipes/import-url', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    requireUser(req);
    const { url } = z.object({ url: z.string().url().max(1000) }).parse(req.body);
    let html: string;
    try {
      html = await safeFetchText(url, 3 * 1024 * 1024);
    } catch (e) {
      throw new AppError('fetch_failed', `Could not load that page: ${(e as Error).message}`, 400);
    }
    const draft = extractRecipeFromHtml(html, url);
    if (!draft) {
      throw new AppError('no_recipe', "That page doesn't include recipe data Mise can read. Copy the recipe text and use Paste instead.", 422);
    }
    return { draft };
  });

  app.post('/api/recipes/parse-text', async (req) => {
    requireUser(req);
    const { text } = z.object({ text: z.string().min(3).max(50000) }).parse(req.body);
    return { draft: parseRecipeText(text) };
  });

  /* ----------------------------- Assistant --------------------------- */

  app.post('/api/assistant/chat', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const a = requireUser(req);
    const body = z.object({ messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(8000) })).min(1).max(40) }).parse(req.body);
    return chat(db, a.householdId, body.messages, a.displayName);
  });

  /* --------------------------- Integrations -------------------------- */

  app.get('/api/settings/integrations', async (req) => {
    const a = requireUser(req);
    return getIntegrations(db, a.householdId);
  });

  app.put('/api/settings/integrations', async (req) => {
    const a = requireAdmin(req);
    const body = z
      .object({
        openFoodFacts: z.object({ enabled: z.boolean() }).optional(),
        paperless: z.object({ enabled: z.boolean(), url: z.string().max(300), token: z.string().max(300).optional(), deleteAfterImport: z.boolean() }).optional(),
        ai: z
          .object({ enabled: z.boolean(), provider: z.enum(['anthropic', 'openai_compatible']), model: z.string().max(100), baseUrl: z.string().max(300), apiKey: z.string().max(300).optional() })
          .optional(),
        homeAssistant: z.object({ enabled: z.boolean() }).optional(),
        receipts: z.object({ retentionDays: z.number().int().min(1).max(3650).nullable() }).optional(),
        budget: z.object({ minSaving: z.number().min(0).max(1000) }).optional(),
        notifications: z.object({ mealReminderHour: z.number().int().min(12).max(23) }).optional(),
      })
      .parse(req.body);
    const current = await getIntegrations(db, a.householdId);
    const { secretsSet: _s, ...base } = current;
    const next = { ...base } as typeof base;
    if (body.openFoodFacts) next.openFoodFacts = body.openFoodFacts;
    if (body.paperless) {
      const { token, ...rest } = body.paperless;
      next.paperless = rest;
      if (token !== undefined) await setSetting(db, a.householdId, 'paperless.token', token);
    }
    if (body.ai) {
      const { apiKey, ...rest } = body.ai;
      next.ai = rest;
      if (apiKey !== undefined) await setSetting(db, a.householdId, 'ai.apiKey', apiKey);
    }
    if (body.homeAssistant) next.homeAssistant = { ...next.homeAssistant, enabled: body.homeAssistant.enabled };
    if (body.receipts) next.receipts = body.receipts;
    if (body.budget) next.budget = body.budget;
    if (body.notifications) next.notifications = body.notifications;
    delete (next.paperless as { token?: string }).token;
    delete (next.ai as { apiKey?: string }).apiKey;
    await setSetting(db, a.householdId, 'integrations', next);
    return getIntegrations(db, a.householdId);
  });

  app.post('/api/settings/paperless/test', async (req) => {
    const a = requireAdmin(req);
    const st = await getIntegrations(db, a.householdId, true);
    if (!st.paperless.url || !st.paperless.token) return { ok: false, message: 'Enter the Paperless URL and token first' };
    return testConnection({ url: st.paperless.url, token: st.paperless.token });
  });

  /* ------------------------------ Tokens ----------------------------- */

  app.get('/api/tokens', async (req) => {
    const a = requireAdmin(req);
    const rows = await db.select().from(s.apiTokens).where(and(eq(s.apiTokens.householdId, a.householdId), isNull(s.apiTokens.revokedAt)));
    return rows.map((t) => ({ id: t.id, name: t.name, scopes: t.scopes, createdAt: t.createdAt, lastUsedAt: t.lastUsedAt }));
  });

  app.post('/api/tokens', async (req) => {
    const a = requireAdmin(req);
    const body = z.object({ name: z.string().trim().min(1).max(60), scopes: z.array(z.enum(['read', 'write', 'ha'])).min(1) }).parse(req.body);
    const token = `mise_${randomToken(30)}`;
    const id = crypto.randomUUID();
    await db.insert(s.apiTokens).values({ id, householdId: a.householdId, name: body.name, tokenHash: sha256(token), scopes: body.scopes, createdById: a.userId });
    // Shown once; only the hash is stored.
    return { id, token };
  });

  app.delete('/api/tokens/:id', async (req) => {
    const a = requireAdmin(req);
    const { id } = req.params as { id: string };
    await db.update(s.apiTokens).set({ revokedAt: new Date() }).where(and(eq(s.apiTokens.id, id), eq(s.apiTokens.householdId, a.householdId)));
    return { ok: true };
  });

  /* ------------------------------- Push ------------------------------ */

  app.get('/api/push/key', async () => ({ publicKey: (await getVapid(db)).publicKey }));

  app.post('/api/push/subscribe', async (req) => {
    const a = requireUser(req);
    const body = z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }).parse(req.body);
    await db
      .insert(s.pushSubscriptions)
      .values({ endpoint: body.endpoint, userId: a.userId, householdId: a.householdId, keys: body.keys })
      .onConflictDoUpdate({ target: s.pushSubscriptions.endpoint, set: { userId: a.userId, householdId: a.householdId, keys: body.keys } });
    return { ok: true };
  });

  app.post('/api/push/unsubscribe', async (req) => {
    requireUser(req);
    const body = z.object({ endpoint: z.string().max(1000) }).parse(req.body);
    await db.delete(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, body.endpoint));
    return { ok: true };
  });

  /* ------------------------------ Backups ---------------------------- */

  app.get('/api/backups', async (req) => {
    requireUser(req);
    return listBackups(db);
  });

  app.post('/api/backups', async (req) => {
    requireAdmin(req);
    return createBackup(db, 'manual');
  });

  app.post('/api/backups/:id/verify', async (req) => {
    requireAdmin(req);
    const { id } = req.params as { id: string };
    const [b] = await db.select().from(s.backups).where(eq(s.backups.id, id)).limit(1);
    if (!b) throw notFound('Backup');
    const ok = await verifyBackupFile(path.join(backupDir(), path.basename(b.fileName)));
    await db.update(s.backups).set({ verified: ok }).where(eq(s.backups.id, id));
    return { verified: ok };
  });

  app.post('/api/backups/:id/restore', async (req) => {
    requireAdmin(req);
    const { id } = req.params as { id: string };
    const body = z.object({ confirm: z.literal('RESTORE') }).parse(req.body);
    void body;
    await restoreBackup(db, id);
    return { ok: true, message: 'Restored. Devices will reload their data.' };
  });

  app.get('/api/backups/:id/download', async (req, reply) => {
    requireAdmin(req);
    const { id } = req.params as { id: string };
    const [b] = await db.select().from(s.backups).where(eq(s.backups.id, id)).limit(1);
    if (!b || b.status !== 'ok') throw notFound('Backup');
    reply.header('Content-Type', 'application/gzip').header('Content-Disposition', `attachment; filename="${path.basename(b.fileName)}"`);
    return reply.send(fs.createReadStream(path.join(backupDir(), path.basename(b.fileName))));
  });

  /* ------------------------------ Export ----------------------------- */

  app.get('/api/export', async (req, reply) => {
    const a = requireUser(req);
    const out: Record<string, unknown[]> = {};
    for (const entity of ENTITY_NAMES) {
      const t = ENTITY_TABLES[entity] as typeof s.locations;
      const rows = await db.select().from(t).where(and(eq(t.householdId, a.householdId), eq(t.deleted, false)));
      out[entity] = rows.map((r) => publicRow(entity, r as unknown as Record<string, unknown>));
    }
    const settings = await getIntegrations(db, a.householdId);
    reply.header('Content-Disposition', `attachment; filename="mise-export-${todayISO()}.json"`);
    return { app: 'mise', version: config.appVersion, exportedAt: new Date().toISOString(), settings: { ...settings, secretsSet: undefined }, data: out };
  });

  app.get('/api/export/csv/:entity', async (req, reply) => {
    const a = requireUser(req);
    const { entity } = req.params as { entity: string };
    if (!ENTITY_NAMES.includes(entity as EntityName)) throw notFound('Export');
    const t = ENTITY_TABLES[entity as EntityName] as typeof s.locations;
    const rows = (await db.select().from(t).where(and(eq(t.householdId, a.householdId), eq(t.deleted, false)))).map((r) => publicRow(entity as EntityName, r as unknown as Record<string, unknown>)!);
    const cols = rows.length ? Object.keys(rows[0]) : ['id'];
    const esc = (v: unknown) => {
      const str = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
      return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };
    const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="mise-${entity}-${todayISO()}.csv"`);
    return csv;
  });

  /* ------------------------------ System ----------------------------- */

  app.get('/api/system', async (req) => {
    requireUser(req);
    const latest = await getSetting<{ version: string; name: string; notes: string; url: string; publishedAt: string } | null>(db, '00000000-0000-0000-0000-000000000000', 'latest_release', null);
    const [lastBackup] = await db.select().from(s.backups).orderBy(desc(s.backups.createdAt)).limit(1);
    return {
      version: config.appVersion,
      latest,
      updateAvailable: !!latest && compareVersions(latest.version, config.appVersion) > 0,
      lastBackup: lastBackup ?? null,
    };
  });

  /** The app tells the server when cooking mode starts or ends, for Home Assistant. */
  app.post('/api/cooking-state', async (req) => {
    const a = requireUser(req);
    const body = z.object({ active: z.boolean(), recipe: z.string().max(160).nullable() }).parse(req.body);
    await setSetting(db, a.householdId, 'cooking_state', { ...body, by: a.displayName, at: new Date().toISOString() });
    await db.insert(s.haEvents).values({ householdId: a.householdId, type: 'cooking_mode', data: { active: body.active, recipe: body.recipe, by: a.displayName } });
    return { ok: true };
  });

  void requireScope;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}
