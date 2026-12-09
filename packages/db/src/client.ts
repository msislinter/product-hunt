import { config as loadEnv } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { schema } from './schema.js';

const { Pool } = pg;

export type Database = NodePgDatabase<typeof schema>;

export interface DbConnection {
  db: Database;
  pool: pg.Pool;
  close: () => Promise<void>;
}

const currentDir = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = resolve(currentDir, '../drizzle');

let envLoaded = false;

function ensureRootEnvLoaded(): void {
  if (envLoaded) return;
  envLoaded = true;
  if (!process.env.DATABASE_URL) {
    loadEnv({ path: resolve(currentDir, '../../../.env'), quiet: true });
  }
}

export function resolveDatabaseUrl(databaseUrl?: string): string {
  if (databaseUrl) return databaseUrl;
  ensureRootEnvLoaded();
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      'DATABASE_URL is not set. Pass a databaseUrl explicitly or configure DATABASE_URL in .env.',
    );
  }
  return url;
}

export function createDbPool(databaseUrl?: string): pg.Pool {
  return new Pool({
    connectionString: resolveDatabaseUrl(databaseUrl),
  });
}

export function createDb(databaseUrlOrPool?: string | pg.Pool): DbConnection {
  const ownsPool = !(databaseUrlOrPool instanceof Pool);
  const pool =
    databaseUrlOrPool instanceof Pool
      ? databaseUrlOrPool
      : createDbPool(databaseUrlOrPool);
  const db = drizzle(pool, { schema });
  return {
    db,
    pool,
    close: async () => {
      if (ownsPool) {
        await pool.end();
      }
    },
  };
}

let singleton: DbConnection | null = null;

export function getDb(databaseUrl?: string): Database {
  if (!singleton) {
    singleton = createDb(databaseUrl);
  }
  return singleton.db;
}

export function getPool(databaseUrl?: string): pg.Pool {
  if (!singleton) {
    singleton = createDb(databaseUrl);
  }
  return singleton.pool;
}

export async function closeDb(): Promise<void> {
  if (singleton) {
    const conn = singleton;
    singleton = null;
    await conn.close();
  }
}

export async function runMigrations(
  databaseUrlOrPool?: string | pg.Pool,
): Promise<void> {
  const conn = createDb(databaseUrlOrPool);
  try {
    await migrate(conn.db, { migrationsFolder: MIGRATIONS_DIR });
  } finally {
    await conn.close();
  }
}
