import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import * as schema from './schema.js';
import { config } from '../config.js';

// Return DATE columns as plain YYYY-MM-DD strings.
pg.types.setTypeParser(1082, (v) => v);

export type DB = ReturnType<typeof createDb>['db'];
export type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];

export function createDb(url = config.databaseUrl) {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const db = drizzle({ client: pool, schema, casing: 'snake_case' });
  return { pool, db };
}

export function migrationsFolder(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(here, '../drizzle'), path.resolve(here, '../../drizzle'), path.resolve(process.cwd(), 'drizzle')];
  const found = candidates.find((c) => fs.existsSync(path.join(c, 'meta/_journal.json')));
  if (!found) throw new Error('Migrations folder not found');
  return found;
}

export async function runMigrations(db: DB): Promise<void> {
  await migrate(db, { migrationsFolder: migrationsFolder() });
}
