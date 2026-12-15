// ==============================================================================
// BlinkFarms — server database layer (Neon/Postgres via DATABASE_URL,
// SQLite for local development with zero external accounts)
//
// One environment variable decides everything:
//   DATABASE_URL=postgres://…            -> Postgres (Neon pooled endpoint
//                                            recommended; SSL auto-enabled for
//                                            Neon/Supabase hosts or sslmode)
//   DATABASE_URL=sqlite:./data/app.db    -> SQLite file (Node >= 22.5,
//                                            built-in node:sqlite, no native deps)
//   (unset)                              -> SQLite at ./data/blinkfarms.db
//                                           relative to the blinkui cwd
//
// The same portable SQL runs on both dialects: TEXT ids (uuid), ISO-8601 TEXT
// timestamps, INTEGER booleans, TEXT JSON. Queries use $1..$n placeholders;
// the SQLite driver translates them to ?. Migrations are versioned and applied
// automatically on first use (advisory-locked on Postgres so concurrent
// instances cannot race; safe behind PgBouncer transaction pooling because
// the lock is transaction-scoped and no session state is used anywhere).
//
// This module is server-only. DATABASE_URL is a secret: never expose it via
// NEXT_PUBLIC_* and never return it from an API route.
// ==============================================================================

import { createRequire } from 'module';
import { mkdirSync } from 'fs';
import path from 'path';
import type { Pool as PgPool, PoolClient } from 'pg';

export type DbKind = 'postgres' | 'sqlite';
export type Row = Record<string, unknown>;
export type DbValue = string | number | null;

export interface Db {
  kind: DbKind;
  query<T extends Row = Row>(sql: string, params?: DbValue[]): Promise<T[]>;
  /** Run fn inside a transaction; the tx handle has the same query() shape. */
  transaction<T>(fn: (tx: Pick<Db, 'query' | 'kind'>) => Promise<T>): Promise<T>;
}

interface DbState {
  db: Db;
  ready: Promise<void>;
}

const globalState = globalThis as unknown as { __blinkfarmsDb?: DbState };

function resolveDatabaseUrl(): { kind: DbKind; url: string } {
  const raw = (process.env.DATABASE_URL || '').trim();
  if (!raw) {
    return { kind: 'sqlite', url: 'sqlite:./data/blinkfarms.db' };
  }
  if (/^postgres(ql)?:\/\//i.test(raw)) return { kind: 'postgres', url: raw };
  if (/^(sqlite|file):/i.test(raw)) return { kind: 'sqlite', url: raw };
  throw new Error(
    'DATABASE_URL must start with postgres://, postgresql://, sqlite: or file: ' +
      '(value not shown). Fix the environment variable; the app will not guess.'
  );
}

export function databaseKind(): DbKind {
  return resolveDatabaseUrl().kind;
}

// ---------------------------------------------------------------------------
// Migrations. Append new versions; never edit an applied one.
// Types are written per dialect from one definition so the schemas cannot
// drift apart silently.
// ---------------------------------------------------------------------------

interface ColumnDef {
  name: string;
  type: 'text' | 'int' | 'real';
  constraints?: string;
}

function createTableSql(
  kind: DbKind,
  table: string,
  columns: ColumnDef[],
  extra: string[] = []
): string {
  const typeMap = {
    text: 'TEXT',
    int: kind === 'postgres' ? 'BIGINT' : 'INTEGER',
    real: kind === 'postgres' ? 'DOUBLE PRECISION' : 'REAL',
  } as const;
  const parts = columns.map(
    (c) => `${c.name} ${typeMap[c.type]}${c.constraints ? ' ' + c.constraints : ''}`
  );
  return `CREATE TABLE IF NOT EXISTS ${table} (${[...parts, ...extra].join(', ')})`;
}

const MIGRATIONS: Array<{ version: number; name: string; statements: (kind: DbKind) => string[] }> = [
  {
    version: 1,
    name: 'users_sessions_fields_plans_conversations',
    statements: (kind) => [
      createTableSql(kind, 'users', [
        { name: 'id', type: 'text', constraints: 'PRIMARY KEY' },
        { name: 'email', type: 'text', constraints: 'NOT NULL UNIQUE' },
        { name: 'name', type: 'text', constraints: 'NOT NULL DEFAULT \'\'' },
        // NULL for Google/Supabase-only accounts (no local password).
        { name: 'password_hash', type: 'text' },
        { name: 'auth_provider', type: 'text', constraints: "NOT NULL DEFAULT 'password'" },
        { name: 'google_sub', type: 'text', constraints: 'UNIQUE' },
        { name: 'supabase_sub', type: 'text', constraints: 'UNIQUE' },
        { name: 'onboarding_completed', type: 'int', constraints: 'NOT NULL DEFAULT 0' },
        { name: 'created_at', type: 'text', constraints: 'NOT NULL' },
        { name: 'updated_at', type: 'text', constraints: 'NOT NULL' },
      ]),
      createTableSql(
        kind,
        'sessions',
        [
          // sha256(session token) hex — the raw token only exists in the cookie.
          { name: 'id', type: 'text', constraints: 'PRIMARY KEY' },
          { name: 'user_id', type: 'text', constraints: 'NOT NULL' },
          { name: 'csrf_token', type: 'text', constraints: 'NOT NULL' },
          { name: 'created_at', type: 'text', constraints: 'NOT NULL' },
          { name: 'expires_at', type: 'text', constraints: 'NOT NULL' },
          { name: 'last_seen_at', type: 'text', constraints: 'NOT NULL' },
        ],
        ['FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE']
      ),
      'CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)',
      createTableSql(
        kind,
        'fields',
        [
          { name: 'id', type: 'text', constraints: 'PRIMARY KEY' },
          { name: 'owner_id', type: 'text', constraints: 'NOT NULL' },
          { name: 'name', type: 'text', constraints: 'NOT NULL' },
          { name: 'latitude', type: 'real', constraints: 'NOT NULL' },
          { name: 'longitude', type: 'real', constraints: 'NOT NULL' },
          { name: 'area_feddan', type: 'real' },
          { name: 'preset_id', type: 'text' },
          { name: 'polygon_json', type: 'text' },
          { name: 'wizard_json', type: 'text' },
          { name: 'priorities_json', type: 'text' },
          { name: 'created_at', type: 'text', constraints: 'NOT NULL' },
          { name: 'updated_at', type: 'text', constraints: 'NOT NULL' },
        ],
        ['FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE']
      ),
      'CREATE INDEX IF NOT EXISTS idx_fields_owner ON fields(owner_id, updated_at)',
      createTableSql(
        kind,
        'rotation_plans',
        [
          { name: 'id', type: 'text', constraints: 'PRIMARY KEY' },
          { name: 'owner_id', type: 'text', constraints: 'NOT NULL' },
          { name: 'field_id', type: 'text' },
          { name: 'title', type: 'text', constraints: 'NOT NULL' },
          { name: 'strategy', type: 'text', constraints: 'NOT NULL' },
          { name: 'plan_json', type: 'text', constraints: 'NOT NULL' },
          { name: 'created_at', type: 'text', constraints: 'NOT NULL' },
          { name: 'updated_at', type: 'text', constraints: 'NOT NULL' },
        ],
        [
          'FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE',
          'FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL',
        ]
      ),
      'CREATE INDEX IF NOT EXISTS idx_plans_owner ON rotation_plans(owner_id, updated_at)',
      createTableSql(
        kind,
        'chat_conversations',
        [
          { name: 'id', type: 'text', constraints: 'PRIMARY KEY' },
          { name: 'owner_id', type: 'text', constraints: 'NOT NULL' },
          { name: 'field_id', type: 'text' },
          { name: 'title', type: 'text', constraints: "NOT NULL DEFAULT ''" },
          { name: 'created_at', type: 'text', constraints: 'NOT NULL' },
          { name: 'updated_at', type: 'text', constraints: 'NOT NULL' },
        ],
        [
          'FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE',
          'FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL',
        ]
      ),
      'CREATE INDEX IF NOT EXISTS idx_conversations_owner ON chat_conversations(owner_id, updated_at)',
      createTableSql(
        kind,
        'chat_messages',
        [
          { name: 'id', type: 'text', constraints: 'PRIMARY KEY' },
          { name: 'conversation_id', type: 'text', constraints: 'NOT NULL' },
          // Denormalised owner: every read filters on it, so a guessed
          // conversation id can never cross accounts.
          { name: 'owner_id', type: 'text', constraints: 'NOT NULL' },
          { name: 'role', type: 'text', constraints: 'NOT NULL' },
          { name: 'content', type: 'text', constraints: 'NOT NULL' },
          { name: 'created_at', type: 'text', constraints: 'NOT NULL' },
        ],
        ['FOREIGN KEY (conversation_id) REFERENCES chat_conversations(id) ON DELETE CASCADE']
      ),
      'CREATE INDEX IF NOT EXISTS idx_messages_conversation ON chat_messages(conversation_id, created_at)',
      createTableSql(kind, 'auth_attempts', [
        { name: 'id', type: 'text', constraints: 'PRIMARY KEY' },
        { name: 'kind', type: 'text', constraints: 'NOT NULL' },
        // sha256(kind + ip + email) — no raw IPs/emails kept for rate limiting.
        { name: 'bucket', type: 'text', constraints: 'NOT NULL' },
        { name: 'created_at', type: 'text', constraints: 'NOT NULL' },
      ]),
      'CREATE INDEX IF NOT EXISTS idx_auth_attempts_bucket ON auth_attempts(bucket, created_at)',
    ],
  },
  {
    // Account settings (language / area unit / read-aloud / goal).
    // Nullable columns: NULL = never set on the account, so the device
    // copy fills the gap and is migrated up on first sign-in. Values
    // are validated in lib/settings.ts before they reach this table.
    version: 2,
    name: 'user_settings',
    statements: (kind) => [
      createTableSql(
        kind,
        'user_settings',
        [
          { name: 'owner_id', type: 'text', constraints: 'PRIMARY KEY' },
          { name: 'lang', type: 'text' },
          { name: 'area_unit', type: 'text' },
          { name: 'tts_autoplay', type: 'int' },
          { name: 'goal', type: 'text' },
          { name: 'updated_at', type: 'text', constraints: 'NOT NULL' },
        ],
        ['FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE']
      ),
    ],
  },
  {
    // Idempotency claims for owner-scoped creation (field/conversation/plan
    // and the chat route's implicit conversation creation). DB-backed on
    // purpose: unlike the in-process rate limiters/caches, a claim must hold
    // across instances and restarts, or a retry landing on another process
    // would duplicate the row. The client key itself is never stored — only
    // sha256(scope + key) — and claims expire (24 h, see store.ts).
    version: 3,
    name: 'idempotency_keys',
    statements: (kind) => [
      createTableSql(
        kind,
        'idempotency_keys',
        [
          { name: 'owner_id', type: 'text', constraints: 'NOT NULL' },
          { name: 'scope', type: 'text', constraints: 'NOT NULL' },
          { name: 'key_hash', type: 'text', constraints: 'NOT NULL' },
          // sha256 of the canonical validated payload: same key + different
          // payload is a conflict (409), never a silent replay of the first.
          { name: 'request_hash', type: 'text', constraints: 'NOT NULL' },
          { name: 'resource_id', type: 'text', constraints: 'NOT NULL' },
          { name: 'created_at', type: 'text', constraints: 'NOT NULL' },
          { name: 'expires_at', type: 'text', constraints: 'NOT NULL' },
        ],
        [
          'PRIMARY KEY (owner_id, scope, key_hash)',
          'FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE',
        ]
      ),
      'CREATE INDEX IF NOT EXISTS idx_idempotency_expiry ON idempotency_keys(expires_at)',
    ],
  },
  {
    // Round-11 integration heal: the units and safety slices each
    // shipped their table as version 2 on separate branches. Merged
    // numbering is v2=user_settings, v3=idempotency_keys; a database
    // that ran the safety branch alone has v2=idempotency_keys and
    // would skip user_settings forever (runner keys on version).
    // This ensure-both migration (CREATE TABLE IF NOT EXISTS) heals
    // every branch database; on a fresh/merged one it is a no-op.
    version: 4,
    name: 'r11_ensure_user_settings_and_idempotency_keys',
    statements: (kind) => [
      createTableSql(
        kind,
        'user_settings',
        [
          { name: 'owner_id', type: 'text', constraints: 'PRIMARY KEY' },
          { name: 'lang', type: 'text' },
          { name: 'area_unit', type: 'text' },
          { name: 'tts_autoplay', type: 'int' },
          { name: 'goal', type: 'text' },
          { name: 'updated_at', type: 'text', constraints: 'NOT NULL' },
        ],
        ['FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE']
      ),
      createTableSql(
        kind,
        'idempotency_keys',
        [
          { name: 'owner_id', type: 'text', constraints: 'NOT NULL' },
          { name: 'scope', type: 'text', constraints: 'NOT NULL' },
          { name: 'key_hash', type: 'text', constraints: 'NOT NULL' },
          // sha256 of the canonical validated payload: same key + different
          // payload is a conflict (409), never a silent replay of the first.
          { name: 'request_hash', type: 'text', constraints: 'NOT NULL' },
          { name: 'resource_id', type: 'text', constraints: 'NOT NULL' },
          { name: 'created_at', type: 'text', constraints: 'NOT NULL' },
          { name: 'expires_at', type: 'text', constraints: 'NOT NULL' },
        ],
        [
          'PRIMARY KEY (owner_id, scope, key_hash)',
          'FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE',
        ]
      ),
      'CREATE INDEX IF NOT EXISTS idx_idempotency_expiry ON idempotency_keys(expires_at)',
    ],
  },
  {
    // Password-reset tokens (r13). Only sha256(token) is stored — the raw
    // token exists solely in the emailed link, exactly like session ids.
    // Short-lived (30 min, see passwordReset.ts), single-use (used_at),
    // and a fresh request deletes the user's earlier tokens, so at most
    // one live token per account exists at any moment.
    version: 5,
    name: 'password_reset_tokens',
    statements: (kind) => [
      createTableSql(
        kind,
        'password_reset_tokens',
        [
          { name: 'token_hash', type: 'text', constraints: 'PRIMARY KEY' },
          { name: 'user_id', type: 'text', constraints: 'NOT NULL' },
          { name: 'created_at', type: 'text', constraints: 'NOT NULL' },
          { name: 'expires_at', type: 'text', constraints: 'NOT NULL' },
          // NULL until consumed; a consumed row is kept so reuse is
          // rejected as used, not mistaken for a fresh token.
          { name: 'used_at', type: 'text' },
        ],
        ['FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE']
      ),
      'CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens(user_id)',
    ],
  },
  {
    // Scouting pins (r14): the farmer's dated observations inside their
    // own field, with one optional photo each. owner_id is denormalised
    // on both tables (same discipline as chat_messages) so every read
    // filters on it and a guessed id can never cross accounts. The photo
    // bytes live in the database as base64 TEXT: one portable schema for
    // SQLite and Neon, no filesystem path to traverse, no external bucket
    // to configure — at the cost of ~33% size, bounded by the 1.5 MB cap
    // and client-side downscaling (see lib/scoutingPins.ts). Deleting a
    // field or account cascades its pins and photos away with it.
    version: 6,
    name: 'scouting_pins',
    statements: (kind) => [
      createTableSql(
        kind,
        'scouting_pins',
        [
          { name: 'id', type: 'text', constraints: 'PRIMARY KEY' },
          { name: 'owner_id', type: 'text', constraints: 'NOT NULL' },
          { name: 'field_id', type: 'text', constraints: 'NOT NULL' },
          { name: 'latitude', type: 'real', constraints: 'NOT NULL' },
          { name: 'longitude', type: 'real', constraints: 'NOT NULL' },
          { name: 'note', type: 'text', constraints: "NOT NULL DEFAULT ''" },
          { name: 'observed_at', type: 'text', constraints: 'NOT NULL' },
          { name: 'created_at', type: 'text', constraints: 'NOT NULL' },
          { name: 'updated_at', type: 'text', constraints: 'NOT NULL' },
        ],
        [
          'FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE',
          'FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE CASCADE',
        ]
      ),
      'CREATE INDEX IF NOT EXISTS idx_scouting_pins_field ON scouting_pins(field_id, owner_id, observed_at)',
      createTableSql(
        kind,
        'scouting_pin_photos',
        [
          { name: 'pin_id', type: 'text', constraints: 'PRIMARY KEY' },
          { name: 'owner_id', type: 'text', constraints: 'NOT NULL' },
          // Sniffed server-side from magic bytes, never the declared type.
          { name: 'mime', type: 'text', constraints: 'NOT NULL' },
          { name: 'byte_size', type: 'int', constraints: 'NOT NULL' },
          { name: 'data_b64', type: 'text', constraints: 'NOT NULL' },
          { name: 'created_at', type: 'text', constraints: 'NOT NULL' },
          { name: 'updated_at', type: 'text', constraints: 'NOT NULL' },
        ],
        ['FOREIGN KEY (pin_id) REFERENCES scouting_pins(id) ON DELETE CASCADE']
      ),
    ],
  },
];

async function runMigrations(db: Db): Promise<void> {
  await db.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version BIGINT PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)'
  );
  const applied = new Set(
    (await db.query<{ version: number | string }>('SELECT version FROM schema_migrations')).map(
      (r) => Number(r.version)
    )
  );
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    await db.transaction(async (tx) => {
      if (tx.kind === 'postgres') {
        // Serialise concurrent instances; xact lock is PgBouncer-safe.
        await tx.query('SELECT pg_advisory_xact_lock($1)', [727272]);
        const again = await tx.query(
          'SELECT version FROM schema_migrations WHERE version = $1',
          [migration.version]
        );
        if (again.length > 0) return;
      }
      for (const statement of migration.statements(tx.kind)) {
        await tx.query(statement);
      }
      await tx.query(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)',
        [migration.version, migration.name, new Date().toISOString()]
      );
    });
  }
}

// ---------------------------------------------------------------------------
// Postgres (Neon) driver
// ---------------------------------------------------------------------------

function postgresSsl(url: string): { rejectUnauthorized: boolean } | false {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const sslmode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
  if (sslmode === 'disable') return false;
  const host = parsed.hostname.toLowerCase();
  const needsSsl =
    sslmode === 'require' ||
    sslmode.startsWith('verify') ||
    host.endsWith('.neon.tech') ||
    host.endsWith('.supabase.co') ||
    host.endsWith('.pooler.supabase.com');
  if (!needsSsl) return false;
  // Neon/Supabase present publicly-trusted certificates; verification stays on
  // unless the operator explicitly opts out for a private CA setup.
  return { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' };
}

function createPostgresDb(url: string): Db {
  const require = createRequire(import.meta.url);
  const { Pool } = require('pg') as typeof import('pg');
  const poolMax = Number(process.env.DATABASE_POOL_MAX || '5');
  const pool: PgPool = new Pool({
    connectionString: url,
    ssl: postgresSsl(url),
    max: Number.isFinite(poolMax) && poolMax > 0 ? Math.min(poolMax, 20) : 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: 'blinkfarms-ui',
  });
  pool.on('error', (err) => {
    // Idle-client errors must not crash the process; the next query reconnects.
    console.error('Postgres pool error:', err.message);
  });

  const runOn = async <T extends Row>(
    client: PgPool | PoolClient,
    sql: string,
    params: DbValue[]
  ): Promise<T[]> => {
    const result = await client.query(sql, params);
    return result.rows as T[];
  };

  return {
    kind: 'postgres',
    query: (sql, params = []) => runOn(pool, sql, params),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn({
          kind: 'postgres',
          query: (sql, params = []) => runOn(client, sql, params),
        });
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// SQLite driver (local development; built into Node >= 22.5)
// ---------------------------------------------------------------------------

function sqliteFilePath(url: string): string {
  const rest = url.replace(/^(sqlite|file):/i, '').replace(/^\/\//, '');
  const decoded = decodeURIComponent(rest.split('?')[0]);
  if (!decoded || decoded === ':memory:') return ':memory:';
  return path.isAbsolute(decoded) ? decoded : path.resolve(process.cwd(), decoded);
}

function toSqliteSql(sql: string, params: DbValue[]): string {
  const seen: number[] = [];
  const translated = sql.replace(/\$(\d+)/g, (_m, n: string) => {
    seen.push(Number(n));
    return '?';
  });
  const expected = params.map((_p, i) => i + 1);
  if (seen.length !== expected.length || seen.some((v, i) => v !== expected[i])) {
    throw new Error(
      `SQL placeholders must be $1..$${params.length} in order; got [${seen.join(',')}]`
    );
  }
  return translated;
}

function createSqliteDb(url: string): Db {
  const file = sqliteFilePath(url);
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const require = createRequire(import.meta.url);
  let DatabaseSync: new (filename: string) => {
    prepare: (sql: string) => {
      all: (...params: DbValue[]) => Row[];
      run: (...params: DbValue[]) => unknown;
    };
    exec: (sql: string) => void;
  };
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {
    throw new Error(
      'SQLite fallback needs Node >= 22.5 (built-in node:sqlite). ' +
        'Upgrade Node, or set DATABASE_URL to a Postgres/Neon connection string.'
    );
  }
  const sqlite = new DatabaseSync(file);
  sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

  const run = <T extends Row>(sql: string, params: DbValue[]): T[] => {
    const translated = toSqliteSql(sql, params);
    const stmt = sqlite.prepare(translated);
    if (/^\s*(SELECT|WITH)/i.test(translated)) return stmt.all(...params) as T[];
    stmt.run(...params);
    return [];
  };

  // DatabaseSync is synchronous, but a transaction spans awaits; serialise
  // transactions so two of them cannot interleave statements.
  let txChain: Promise<unknown> = Promise.resolve();

  return {
    kind: 'sqlite',
    query: async (sql, params = []) => run(sql, params),
    transaction(fn) {
      const task = txChain.then(async () => {
        sqlite.exec('BEGIN IMMEDIATE');
        try {
          const result = await fn({
            kind: 'sqlite',
            query: async (sql, params = []) => run(sql, params),
          });
          sqlite.exec('COMMIT');
          return result;
        } catch (err) {
          try {
            sqlite.exec('ROLLBACK');
          } catch {
            /* already rolled back */
          }
          throw err;
        }
      });
      txChain = task.catch(() => undefined);
      return task;
    },
  };
}

// ---------------------------------------------------------------------------

/** Shared DB handle; migrations run once before the first query resolves. */
export async function getDb(): Promise<Db> {
  if (!globalState.__blinkfarmsDb) {
    const { kind, url } = resolveDatabaseUrl();
    const db = kind === 'postgres' ? createPostgresDb(url) : createSqliteDb(url);
    const state: DbState = { db, ready: Promise.resolve() };
    state.ready = runMigrations(db).catch((err) => {
      // Do not cache a failed bootstrap forever: next request retries.
      if (globalState.__blinkfarmsDb === state) delete globalState.__blinkfarmsDb;
      throw err;
    });
    globalState.__blinkfarmsDb = state;
  }
  await globalState.__blinkfarmsDb.ready;
  return globalState.__blinkfarmsDb.db;
}

export async function appliedMigrationVersions(): Promise<number[]> {
  const db = await getDb();
  const rows = await db.query<{ version: number | string }>(
    'SELECT version FROM schema_migrations ORDER BY version'
  );
  return rows.map((r) => Number(r.version));
}

/** True for unique-constraint violations on either dialect. */
export function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  return (
    e.code === '23505' || // Postgres unique_violation
    (typeof e.message === 'string' && /UNIQUE constraint failed/i.test(e.message))
  );
}
