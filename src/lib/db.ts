import { getConfig } from "./config";
import { MIGRATIONS } from "./schema";

/**
 * Минимальный доступ к PostgreSQL. В продакшене — пул `pg` по DATABASE_URL,
 * в разработке и тестах — PGlite (PostgreSQL в WebAssembly), диалект тот же.
 */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Несколько SQL-операторов без параметров (миграции). */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

export interface DbOptions {
  databaseUrl?: string;
  pgliteDir?: string;
}

export async function openDb({ databaseUrl, pgliteDir }: DbOptions): Promise<Db> {
  let db: Db;

  if (databaseUrl) {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: databaseUrl });

    db = {
      query: async <T,>(sql: string, params: unknown[] = []) =>
        (await pool.query(sql, params)).rows as T[],
      exec: async (sql: string) => {
        await pool.query(sql);
      },
      close: () => pool.end(),
    };
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    const dir = pgliteDir ?? "memory://";

    if (dir !== "memory://") {
      const { mkdir } = await import("node:fs/promises");

      await mkdir(dir, { recursive: true });
    }
    const pg = dir === "memory://" ? new PGlite() : new PGlite(dir);

    db = {
      query: async <T,>(sql: string, params: unknown[] = []) =>
        (await pg.query<T>(sql, params)).rows,
      exec: async (sql: string) => {
        await pg.exec(sql);
      },
      close: () => pg.close(),
    };
  }

  await migrate(db);

  return db;
}

async function migrate(db: Db): Promise<void> {
  await db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  );
  const rows = await db.query<{ version: number }>("SELECT version FROM schema_migrations");
  const applied = new Set(rows.map((r) => Number(r.version)));

  for (const [index, sql] of MIGRATIONS.entries()) {
    const version = index + 1;

    if (!applied.has(version)) {
      await db.exec(sql);
      await db.query("INSERT INTO schema_migrations (version) VALUES ($1)", [version]);
    }
  }
}

const globalForDb = globalThis as unknown as { chusoftDb?: Promise<Db> };

/** Общее подключение приложения (переживает перезагрузку модулей в dev). */
export function getDb(): Promise<Db> {
  if (!globalForDb.chusoftDb) {
    const config = getConfig();

    const opening = openDb({
      databaseUrl: config.databaseUrl,
      pgliteDir: config.pgliteDir,
    });

    // Неудачное подключение не запоминаем: следующий запрос попробует снова.
    opening.catch(() => {
      if (globalForDb.chusoftDb === opening) {
        globalForDb.chusoftDb = undefined;
      }
    });
    globalForDb.chusoftDb = opening;
  }

  return globalForDb.chusoftDb;
}
