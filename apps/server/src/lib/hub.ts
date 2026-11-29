import pg from 'pg';
import { CHANGES_CHANNEL } from '../commands/index.js';

/**
 * Fans out Postgres NOTIFY messages to Server-Sent Event connections, so the
 * other phone sees a change within a second or two.
 */
export class ChangeHub {
  private subs = new Map<string, Set<() => void>>();
  private client: pg.Client | null = null;
  private stopped = false;

  constructor(private url: string) {}

  async start() {
    const connect = async () => {
      if (this.stopped) return;
      const c = new pg.Client({ connectionString: this.url });
      c.on('notification', (n) => this.emit(n.payload ?? ''));
      c.on('error', () => {
        this.client = null;
        setTimeout(connect, 3000);
      });
      try {
        await c.connect();
        await c.query(`LISTEN ${CHANGES_CHANNEL}`);
        this.client = c;
      } catch {
        setTimeout(connect, 3000);
      }
    };
    await connect();
  }

  emit(householdId: string) {
    for (const fn of this.subs.get(householdId) ?? []) {
      try {
        fn();
      } catch {
        /* closed */
      }
    }
  }

  subscribe(householdId: string, fn: () => void) {
    const set = this.subs.get(householdId) ?? new Set();
    set.add(fn);
    this.subs.set(householdId, set);
    return () => set.delete(fn);
  }

  async stop() {
    this.stopped = true;
    await this.client?.end().catch(() => undefined);
  }
}
