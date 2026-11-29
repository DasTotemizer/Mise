import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { desc, eq, lt } from 'drizzle-orm';
import * as s from '../db/schema.js';
import type { DB } from '../db/index.js';
import { config } from '../config.js';
import { AppError } from '../lib/errors.js';

/**
 * Backups: a custom-format pg_dump plus the uploads folder, in one .tar.gz
 * under DATA_DIR/backups. Daily by default, kept 30 days, checked after
 * writing by listing the dump and the archive.
 */

export const backupDir = () => path.join(config.dataDir, 'backups');
export const uploadsDir = () => path.join(config.dataDir, 'uploads');

function run(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; cwd?: string } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...opts.env }, cwd: opts.cwd });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err.slice(-500)}`))));
  });
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

export async function createBackup(db: DB, kind: 'scheduled' | 'manual' | 'pre_update', dbUrl = config.databaseUrl): Promise<{ id: string; fileName: string }> {
  await fs.mkdir(backupDir(), { recursive: true });
  await fs.mkdir(uploadsDir(), { recursive: true });
  const id = crypto.randomUUID();
  const fileName = `mise-${stamp()}-${kind}.tar.gz`;
  let recorded = true;
  try {
    await db.insert(s.backups).values({ id, fileName, kind, status: 'running', appVersion: config.appVersion });
  } catch {
    // Before the first migration the table may not exist yet.
    recorded = false;
  }
  const work = await fs.mkdtemp(path.join(backupDir(), '.work-'));
  try {
    await run(config.pgDumpPath, ['--format=custom', '--no-owner', '--file', path.join(work, 'db.dump'), dbUrl]);
    await fs.writeFile(path.join(work, 'manifest.json'), JSON.stringify({ app: 'mise', version: config.appVersion, createdAt: new Date().toISOString(), kind }));
    await run('tar', ['-czf', path.join(backupDir(), fileName), '-C', work, 'db.dump', 'manifest.json', '-C', config.dataDir, 'uploads']);
    const verified = await verifyBackupFile(path.join(backupDir(), fileName));
    const stat = await fs.stat(path.join(backupDir(), fileName));
    if (recorded) await db.update(s.backups).set({ status: 'ok', size: stat.size, verified, finishedAt: new Date() }).where(eq(s.backups.id, id));
    return { id, fileName };
  } catch (e) {
    if (recorded) await db.update(s.backups).set({ status: 'failed', error: String((e as Error).message).slice(0, 1000), finishedAt: new Date() }).where(eq(s.backups.id, id));
    throw e;
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

/** Integrity check: the archive lists cleanly and the dump's table of contents is readable. */
export async function verifyBackupFile(file: string): Promise<boolean> {
  const work = await fs.mkdtemp(path.join(backupDir(), '.verify-'));
  try {
    const list = await run('tar', ['-tzf', file]);
    if (!list.includes('db.dump')) return false;
    await run('tar', ['-xzf', file, '-C', work, 'db.dump']);
    const toc = await run(config.pgRestorePath, ['--list', path.join(work, 'db.dump')]);
    return toc.includes('TABLE DATA') || toc.includes('TABLE');
  } catch {
    return false;
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

export async function listBackups(db: DB) {
  return db.select().from(s.backups).orderBy(desc(s.backups.createdAt)).limit(100);
}

export async function pruneBackups(db: DB) {
  const cutoff = new Date(Date.now() - config.backupRetentionDays * 86400000);
  const all = await listBackups(db);
  const okCount = all.filter((b) => b.status === 'ok').length;
  const old = await db.select().from(s.backups).where(lt(s.backups.createdAt, cutoff));
  let keep = Math.max(0, 3 - (okCount - old.filter((b) => b.status === 'ok').length));
  for (const b of old.sort((a, z) => z.createdAt.getTime() - a.createdAt.getTime())) {
    // Always keep at least three good backups, however old.
    if (b.status === 'ok' && keep > 0) {
      keep--;
      continue;
    }
    await fs.rm(path.join(backupDir(), b.fileName), { force: true });
    await db.delete(s.backups).where(eq(s.backups.id, b.id));
  }
}

/** Restores the database and uploads from a backup. The app should be restarted afterwards. */
export async function restoreBackup(db: DB, id: string, dbUrl = config.databaseUrl) {
  const [b] = await db.select().from(s.backups).where(eq(s.backups.id, id)).limit(1);
  if (!b || b.status !== 'ok') throw new AppError('not_found', 'Backup not found', 404);
  const file = path.join(backupDir(), path.basename(b.fileName));
  if (!(await verifyBackupFile(file))) throw new AppError('backup_invalid', 'This backup failed its integrity check', 409);
  // Safety net: back up the current state first.
  await createBackup(db, 'manual', dbUrl);
  const work = await fs.mkdtemp(path.join(backupDir(), '.restore-'));
  try {
    await run('tar', ['-xzf', file, '-C', work]);
    await run(config.pgRestorePath, ['--clean', '--if-exists', '--no-owner', '--single-transaction', '--dbname', dbUrl, path.join(work, 'db.dump')]);
    const restoredUploads = path.join(work, 'uploads');
    await fs.rm(uploadsDir(), { recursive: true, force: true });
    await fs.cp(restoredUploads, uploadsDir(), { recursive: true }).catch(() => fs.mkdir(uploadsDir(), { recursive: true }));
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
  // The restored database has its own backups table; record that a restore happened.
  await bumpSyncEpoch(db);
}

/** Devices compare this value and resync from scratch when it changes. */
export async function bumpSyncEpoch(db: DB) {
  const value = { epoch: crypto.randomUUID() };
  await db
    .insert(s.appSettings)
    .values({ householdId: '00000000-0000-0000-0000-000000000000', key: 'sync_epoch', value, secret: false })
    .onConflictDoUpdate({ target: [s.appSettings.householdId, s.appSettings.key], set: { value, updatedAt: new Date() } });
}

export async function syncEpoch(db: DB): Promise<string> {
  const [row] = await db.select().from(s.appSettings).where(eq(s.appSettings.key, 'sync_epoch')).limit(1);
  if (row) return (row.value as { epoch: string }).epoch;
  await bumpSyncEpoch(db);
  return syncEpoch(db);
}
