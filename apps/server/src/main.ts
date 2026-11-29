import fs from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import { createDb, migrationsFolder, runMigrations } from './db/index.js';
import { config } from './config.js';
import { buildApp } from './app.js';
import { ChangeHub } from './lib/hub.js';
import { startScheduler } from './jobs/runner.js';
import { createBackup } from './services/backup.js';

async function pendingMigrations(db: ReturnType<typeof createDb>['db']): Promise<{ pending: number; hasData: boolean }> {
  const journal = JSON.parse(await fs.readFile(`${migrationsFolder()}/meta/_journal.json`, 'utf8')) as { entries: unknown[] };
  try {
    const r = await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    const applied = Number((r.rows[0] as { n: number }).n);
    return { pending: journal.entries.length - applied, hasData: applied > 0 };
  } catch {
    return { pending: journal.entries.length, hasData: false };
  }
}

async function main() {
  await fs.mkdir(config.dataDir, { recursive: true });
  const { db, pool } = createDb();
  const { pending, hasData } = await pendingMigrations(db);
  if (pending > 0 && hasData) {
    // Updates: back up automatically before changing the schema.
    console.log(`Backing up before ${pending} database migration(s)...`);
    await createBackup(db, 'pre_update');
  }
  await runMigrations(db);
  const hub = new ChangeHub(config.databaseUrl);
  await hub.start();
  const app = await buildApp(db, hub);
  const stop = startScheduler(db, app.log);
  const shutdown = async () => {
    stop();
    await app.close();
    await hub.stop();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  await app.listen({ port: config.port, host: config.host });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
