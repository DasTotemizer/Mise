import webpush from 'web-push';
import { eq } from 'drizzle-orm';
import * as s from '../db/schema.js';
import type { DB } from '../db/index.js';
import { config } from '../config.js';

const SYSTEM_HOUSEHOLD = '00000000-0000-0000-0000-000000000000';
let vapid: { publicKey: string; privateKey: string } | null = null;

/** VAPID keys are generated on first run and kept in the database. */
export async function getVapid(db: DB) {
  if (vapid) return vapid;
  const [row] = await db.select().from(s.appSettings).where(eq(s.appSettings.key, 'vapid')).limit(1);
  if (row) vapid = row.value as typeof vapid;
  else {
    vapid = webpush.generateVAPIDKeys();
    await db.insert(s.appSettings).values({ householdId: SYSTEM_HOUSEHOLD, key: 'vapid', value: vapid as object, secret: false }).onConflictDoNothing();
  }
  return vapid!;
}

export async function sendPush(db: DB, userId: string, payload: { title: string; body: string; url?: string; tag?: string }) {
  const keys = await getVapid(db);
  webpush.setVapidDetails(config.publicUrl.startsWith('https') ? config.publicUrl : 'mailto:admin@localhost', keys.publicKey, keys.privateKey);
  const subs = await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.userId, userId));
  let sent = 0;
  for (const sub of subs) {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(payload), { TTL: 3600 });
      sent++;
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) await db.delete(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, sub.endpoint));
    }
  }
  return sent;
}
