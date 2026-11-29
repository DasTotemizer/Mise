import fs from 'node:fs/promises';
import { and, asc, eq, lte, sql, isNull, lt } from 'drizzle-orm';
import { detectRetailer, nameSimilarity, parseReceiptText, todayISO, type ReceiptLine, householdAway, isAway } from '@mise/shared';
import * as s from '../db/schema.js';
import type { DB } from '../db/index.js';
import { config } from '../config.js';
import { systemWrite } from '../commands/index.js';
import { getRow, updateRow } from '../lib/sync.js';
import { getIntegrations, setSetting } from '../services/settings.js';
import * as paperless from '../services/paperless.js';
import { createBackup, pruneBackups } from '../services/backup.js';
import { sendPush } from '../services/push.js';

export async function enqueue(db: DB, type: string, payload: Record<string, unknown>, householdId: string | null, delayMs = 0) {
  await db.insert(s.jobs).values({ id: crypto.randomUUID(), householdId, type, payload, runAfter: new Date(Date.now() + delayMs) });
}

type JobRow = typeof s.jobs.$inferSelect;
const handlers: Record<string, (db: DB, job: JobRow) => Promise<{ retryInMs?: number } | void>> = {
  'receipt.ocr': processReceipt,
};

export async function runDueJobs(db: DB, limit = 5) {
  const due = await db
    .select()
    .from(s.jobs)
    .where(and(eq(s.jobs.status, 'queued'), lte(s.jobs.runAfter, new Date())))
    .orderBy(asc(s.jobs.runAfter))
    .limit(limit);
  for (const job of due) {
    const claimed = await db
      .update(s.jobs)
      .set({ status: 'running', attempts: sql`${s.jobs.attempts} + 1`, updatedAt: new Date() })
      .where(and(eq(s.jobs.id, job.id), eq(s.jobs.status, 'queued')))
      .returning();
    if (!claimed.length) continue;
    const h = handlers[job.type];
    try {
      const r = h ? await h(db, claimed[0]) : undefined;
      if (r?.retryInMs !== undefined) {
        await db.update(s.jobs).set({ status: 'queued', runAfter: new Date(Date.now() + r.retryInMs), updatedAt: new Date() }).where(eq(s.jobs.id, job.id));
      } else {
        await db.update(s.jobs).set({ status: 'done', updatedAt: new Date() }).where(eq(s.jobs.id, job.id));
      }
    } catch (e) {
      const attempts = claimed[0].attempts;
      const failed = attempts >= 5;
      await db
        .update(s.jobs)
        .set({ status: failed ? 'failed' : 'queued', lastError: String((e as Error).message).slice(0, 1000), runAfter: new Date(Date.now() + 30000 * attempts), updatedAt: new Date() })
        .where(eq(s.jobs.id, job.id));
      if (failed && job.type === 'receipt.ocr' && job.householdId) {
        await systemWrite(db, job.householdId, null, (ctx) => updateRow(ctx, 'receipts', String(job.payload && (job.payload as { receiptId: string }).receiptId), { status: 'failed', error: (e as Error).message }));
      }
    }
  }
}

/* ---------------------------- Receipt OCR ---------------------------- */

async function processReceipt(db: DB, job: JobRow): Promise<{ retryInMs?: number } | void> {
  const householdId = job.householdId!;
  const { receiptId } = job.payload as { receiptId: string };
  const receipt = await systemWrite(db, householdId, null, (ctx) => getRow<typeof s.receipts.$inferSelect>(ctx, 'receipts', receiptId));
  if (!receipt || receipt.deleted || !['uploaded', 'processing'].includes(receipt.status)) return;
  const settings = await getIntegrations(db, householdId, true);
  const fail = (error: string) => systemWrite(db, householdId, null, (ctx) => updateRow(ctx, 'receipts', receiptId, { status: 'failed', error }));
  if (!settings.paperless.enabled || !settings.paperless.url || !settings.paperless.token) {
    await fail("Receipt reading isn't set up. An admin can connect Paperless-ngx in Settings → Integrations, or you can enter the items by hand.");
    return;
  }
  const cfg = { url: settings.paperless.url, token: settings.paperless.token };
  if (!receipt.externalId) {
    const [file] = await db.select().from(s.files).where(eq(s.files.id, receipt.fileId)).limit(1);
    if (!file) return void (await fail('The receipt image is missing'));
    const taskId = await paperless.uploadDocument(cfg, file.path, file.mime, `Mise receipt ${todayISO()}`);
    await db.update(s.receipts).set({ externalId: `task:${taskId}` }).where(eq(s.receipts.id, receiptId));
    await systemWrite(db, householdId, null, (ctx) => updateRow(ctx, 'receipts', receiptId, { status: 'processing', ocrProvider: 'paperless-ngx' }));
    return { retryInMs: 8000 };
  }
  if (receipt.externalId.startsWith('task:')) {
    const st = await paperless.taskStatus(cfg, receipt.externalId.slice(5));
    if (st.state === 'pending') {
      const age = Date.now() - receipt.createdAt.getTime();
      if (age > 30 * 60000) return void (await fail('Paperless did not finish reading the receipt within 30 minutes'));
      return { retryInMs: Math.min(60000, 5000 + age / 10) };
    }
    if (st.state === 'failed') return void (await fail(`Paperless could not read the receipt: ${st.error}`.slice(0, 500)));
    await db.update(s.receipts).set({ externalId: `doc:${st.documentId}` }).where(eq(s.receipts.id, receiptId));
    receipt.externalId = `doc:${st.documentId}`;
  }
  const docId = receipt.externalId.slice(4);
  const text = await paperless.documentContent(cfg, docId);
  await applyOcrText(db, householdId, receiptId, text);
  if (settings.paperless.deleteAfterImport) await paperless.deleteDocument(cfg, docId);
}

/** Parses OCR text into draft lines and matches them to the catalogue. Exported for tests and manual text entry. */
export async function applyOcrText(db: DB, householdId: string, receiptId: string, text: string) {
  const parsed = parseReceiptText(text);
  const retailers = await db.select().from(s.retailers).where(and(eq(s.retailers.householdId, householdId), eq(s.retailers.deleted, false)));
  const rName = parsed.retailerName ?? detectRetailer(text);
  const retailer = rName ? retailers.find((r) => r.name.toLowerCase() === rName.toLowerCase()) : undefined;
  const products = await db.select().from(s.products).where(and(eq(s.products.householdId, householdId), eq(s.products.deleted, false)));
  const aliases = retailer
    ? await db.select().from(s.receiptAliases).where(and(eq(s.receiptAliases.householdId, householdId), eq(s.receiptAliases.retailerId, retailer.id)))
    : [];
  const lines: ReceiptLine[] = parsed.lines.map((l) => {
    const alias = aliases.find((a) => a.alias === l.raw.replace(/\s*-?£?\d+[.,]\d{2}.*$/, '').trim().toLowerCase());
    let productId: string | null = null;
    let confidence = 0;
    if (alias && products.some((p) => p.id === alias.productId)) {
      productId = alias.productId;
      confidence = 0.95;
    } else {
      let best = 0;
      for (const p of products) {
        const sc = nameSimilarity(l.name, `${p.brand ?? ''} ${p.name}`);
        if (sc > best) {
          best = sc;
          productId = p.id;
        }
      }
      if (best < 0.5) productId = null;
      confidence = productId ? Math.min(0.85, best) : 0;
    }
    const product = products.find((p) => p.id === productId);
    return {
      id: crypto.randomUUID(),
      raw: l.raw,
      name: product?.name ?? l.name,
      productId,
      matchConfidence: Math.round(confidence * 100) / 100,
      quantity: l.quantity,
      price: l.price,
      discount: l.discount,
      promotion: l.promotion,
      locationId: product?.defaultLocationId ?? null,
      isFood: product?.isFood ?? !/\b(toilet|kitchen roll|bleach|detergent|washing|soap|shampoo|bin bag|foil|cling)\b/i.test(l.name),
      include: true,
      ocrUncertain: l.ocrUncertain,
    };
  });
  await systemWrite(db, householdId, null, (ctx) =>
    updateRow(ctx, 'receipts', receiptId, {
      status: 'needs_review',
      ocrText: text.slice(0, 20000),
      retailerId: retailer?.id ?? null,
      purchasedOn: parsed.purchasedOn,
      total: parsed.total,
      lines,
      error: lines.length ? null : 'No item lines were recognised. You can add them by hand.',
    }),
  );
}

/* ---------------------------- Scheduled tasks ---------------------------- */

function localHour(d = new Date()): number {
  return Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: config.timezone }).format(d));
}

/** One gentle evening reminder per planned meal, never repeated. */
export async function sendMealReminders(db: DB) {
  const today = todayISO();
  const households = await db.select().from(s.households);
  for (const h of households) {
    const settings = await getIntegrations(db, h.id);
    if (localHour() < settings.notifications.mealReminderHour) continue;
    const absences = await db.select().from(s.absences).where(and(eq(s.absences.householdId, h.id), eq(s.absences.deleted, false)));
    const abs = absences.map((a) => ({ userId: a.userId, startDate: a.startDate, endDate: a.endDate, deleted: a.deleted }));
    if (householdAway(today, abs)) continue;
    const meals = await db
      .select()
      .from(s.meals)
      .where(and(eq(s.meals.householdId, h.id), eq(s.meals.deleted, false), eq(s.meals.date, today), eq(s.meals.confirmation, 'pending'), isNull(s.meals.reminderSentAt)));
    const due = meals.filter((m) => m.kind === 'recipe' && m.slot === 'dinner');
    if (!due.length) continue;
    const users = await db.select().from(s.users).where(and(eq(s.users.householdId, h.id), eq(s.users.deleted, false)));
    for (const m of due) {
      for (const u of users) {
        if (m.forUserId && m.forUserId !== u.id) continue;
        if (isAway(today, u.id, abs)) continue;
        if ((u.prefs as { mealReminders?: boolean }).mealReminders === false) continue;
        await sendPush(db, u.id, { title: 'Did you make it?', body: `${m.title} was planned for tonight. Tap to confirm.`, url: `/planner?confirm=${m.id}`, tag: `meal-${m.id}` });
      }
      await systemWrite(db, h.id, null, (ctx) => updateRow(ctx, 'meals', m.id, { reminderSentAt: new Date() }));
    }
  }
}

export async function enforceReceiptRetention(db: DB) {
  const today = todayISO();
  const expired = await db.select().from(s.receipts).where(and(lt(s.receipts.retainUntil, today), eq(s.receipts.deleted, false)));
  for (const r of expired) {
    const [file] = await db.select().from(s.files).where(eq(s.files.id, r.fileId)).limit(1);
    if (file && !file.deletedAt) {
      await fs.rm(file.path, { force: true });
      await db.update(s.files).set({ deletedAt: new Date() }).where(eq(s.files.id, file.id));
    }
    await systemWrite(db, r.householdId, null, (ctx) => updateRow(ctx, 'receipts', r.id, { retainUntil: null, error: r.status === 'confirmed' ? 'Image removed under the retention setting' : r.error }));
  }
}

export async function checkForRelease(db: DB) {
  try {
    const res = await fetch(`https://api.github.com/repos/${config.releaseRepo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Mise/${config.appVersion}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return;
    const r = (await res.json()) as { tag_name: string; name: string; body: string; html_url: string; published_at: string };
    await setSetting(db, '00000000-0000-0000-0000-000000000000', 'latest_release', {
      version: r.tag_name.replace(/^v/, ''),
      name: r.name,
      notes: (r.body ?? '').slice(0, 20000),
      url: r.html_url,
      publishedAt: r.published_at,
      checkedAt: new Date().toISOString(),
    });
  } catch {
    /* offline is fine */
  }
}

export function startScheduler(db: DB, log: { error: (o: unknown, m?: string) => void; info: (m: string) => void }) {
  if (config.disableJobs) return () => undefined;
  let lastBackupDay = '';
  let lastDaily = '';
  const tick = async () => {
    try {
      await runDueJobs(db);
    } catch (e) {
      log.error(e, 'job runner failed');
    }
  };
  const slow = async () => {
    try {
      await sendMealReminders(db);
      const day = todayISO();
      if (localHour() >= config.backupHourLocal && lastBackupDay !== day) {
        const existing = await db
          .select({ id: s.backups.id })
          .from(s.backups)
          .where(and(eq(s.backups.kind, 'scheduled'), eq(s.backups.status, 'ok'), sql`${s.backups.createdAt} > now() - interval '20 hours'`))
          .limit(1);
        lastBackupDay = day;
        if (!existing.length) {
          await createBackup(db, 'scheduled');
          await pruneBackups(db);
          log.info('scheduled backup complete');
        }
      }
      if (lastDaily !== day) {
        lastDaily = day;
        await enforceReceiptRetention(db);
        await checkForRelease(db);
      }
    } catch (e) {
      log.error(e, 'scheduled task failed');
    }
  };
  const a = setInterval(tick, 5000);
  const b = setInterval(slow, 5 * 60000);
  setTimeout(slow, 30000);
  return () => {
    clearInterval(a);
    clearInterval(b);
  };
}
