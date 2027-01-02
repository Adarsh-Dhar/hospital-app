// Postgres access for the network app's durable stores. Used only when
// DATABASE_URL is set; otherwise every store falls back to its JSON files so
// local development and the demo apps keep working without Docker.
import { Pool } from "pg";

const g = globalThis as { __rpPool?: Pool };

export function dbEnabled(): boolean {
  return !!process.env.DATABASE_URL;
}

export function pool(): Pool {
  if (!g.__rpPool) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured");
    g.__rpPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
  }
  return g.__rpPool;
}

// Dedicated pool for session-level advisory locks. Lock waiters hold a
// connection for the whole mutation, so they must not compete with the
// connections the mutation itself needs — a shared pool could deadlock when
// every connection is parked in pg_try_advisory_lock.
const gLock = globalThis as { __rpLockPool?: Pool };
export function lockPool(): Pool {
  if (!gLock.__rpLockPool) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured");
    // Sized for concurrent distinct-org mutations plus nested peer calls;
    // per-org in-process serialisation (withOrgLock) bounds how many of
    // these are ever checked out at once.
    gLock.__rpLockPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 16 });
  }
  return gLock.__rpLockPool;
}

export async function q<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const r = await pool().query(text, params);
  return r.rows as T[];
}

// Run fn inside a transaction; the callback gets the same query helper.
export async function tx<T>(fn: (query: typeof q) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  const query = (async (text: string, params: unknown[] = []) =>
    (await client.query(text, params)).rows) as typeof q;
  try {
    await client.query("BEGIN");
    const out = await fn(query);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}
