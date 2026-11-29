/**
 * Maintenance commands, run inside the container:
 *   node dist/cli.js backup
 *   node dist/cli.js list-backups
 *   node dist/cli.js restore <backup-file-name>
 *   node dist/cli.js reset-password <email> <new-password>
 */
import { eq, sql } from 'drizzle-orm';
import { createDb, runMigrations } from './db/index.js';
import * as s from './db/schema.js';
import { createBackup, listBackups, restoreBackup } from './services/backup.js';
import { hashPassword, validatePassword } from './lib/auth.js';

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const { db, pool } = createDb();
  try {
    switch (cmd) {
      case 'migrate':
        await runMigrations(db);
        console.log('Migrations applied');
        break;
      case 'backup':
        console.log(await createBackup(db, 'manual'));
        break;
      case 'list-backups':
        for (const b of await listBackups(db)) console.log(`${b.createdAt.toISOString()}  ${b.status.padEnd(7)} ${b.verified ? 'verified' : '        '}  ${b.fileName}`);
        break;
      case 'restore': {
        const name = args[0];
        const [b] = await db.select().from(s.backups).where(eq(s.backups.fileName, name)).limit(1);
        if (!b) throw new Error(`No backup named ${name}. Use list-backups.`);
        await restoreBackup(db, b.id);
        console.log('Restored. Restart the container.');
        break;
      }
      case 'reset-password': {
        const [email, pw] = args;
        validatePassword(pw);
        const r = await db.update(s.users).set({ passwordHash: await hashPassword(pw) }).where(sql`lower(${s.users.email}) = ${email.toLowerCase()}`).returning();
        console.log(r.length ? 'Password changed' : 'No such user');
        break;
      }
      default:
        console.log('Commands: migrate | backup | list-backups | restore <file> | reset-password <email> <password>');
    }
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
