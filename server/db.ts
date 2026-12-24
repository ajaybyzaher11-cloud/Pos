import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import pg from 'pg';
import type { SellerPermissions } from '../src/types.ts';
import { hasEnvSessionSecret, setRuntimeSessionSecret } from './auth.ts';

type SqlParam = string | number | boolean | null;

export interface DbRunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface DbExecutor {
  get<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T | undefined>;
  all<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  run(sql: string, params?: SqlParam[]): Promise<DbRunResult>;
  insert(sql: string, params?: SqlParam[]): Promise<number>;
  exec(sql: string): Promise<void>;
}

interface SqliteStatementSync {
  get(...params: Array<string | number | null>): unknown;
  all(...params: Array<string | number | null>): unknown[];
  run(...params: Array<string | number | null>): { lastInsertRowid?: number | bigint; changes?: number | bigint };
}

interface SqliteDatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementSync;
}

const KNOWN_POSTGRES_ENV_KEYS = [
  'POSTGRES_URL',
  'POSTGRES_PRISMA_URL',
  'DATABASE_URL',
  'POSTGRES_URL_NON_POOLING',
  'DATABASE_URL_UNPOOLED',
  'NEON_DATABASE_URL',
  'STORAGE_POSTGRES_URL',
  'STORAGE_DATABASE_URL',
  'SUPABASE_DB_URL',
];

function isValidPostgresConnectionString(value: string | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  return /^postgres(?:ql)?:\/\//i.test(trimmed);
}

export function resolvePostgresUrl(): string {
  for (const key of KNOWN_POSTGRES_ENV_KEYS) {
    const val = process.env[key];
    if (isValidPostgresConnectionString(val)) {
      return val.trim();
    }
  }
  for (const [key, val] of Object.entries(process.env)) {
    if (/(?:POSTGRES|DATABASE|PG).*_URL(?:_UNPOOLED|_NON_POOLING)?$/i.test(key) && isValidPostgresConnectionString(val)) {
      return val.trim();
    }
  }
  return '';
}

export function isVercelRuntime(): boolean {
  return process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);
}

export type DbMode = 'postgres' | 'sqlite' | 'ephemeral_unconfigured';

export function getDbStatus(): { mode: DbMode; persistent: boolean; isVercel: boolean } {
  if (isPostgres()) {
    return { mode: 'postgres', persistent: true, isVercel: isVercelRuntime() };
  }
  if (isVercelRuntime()) {
    return { mode: 'ephemeral_unconfigured', persistent: false, isVercel: true };
  }
  return { mode: 'sqlite', persistent: true, isVercel: false };
}

// Parse PostgreSQL INT8 (20) and NUMERIC (1700) as JS numbers to match SQLite semantics
pg.types.setTypeParser(20, (val: string) => parseInt(val, 10));
pg.types.setTypeParser(1700, (val: string) => parseFloat(val));

export function isPostgres(): boolean {
  return Boolean(resolvePostgresUrl());
}

export function sqlGreatest(a: string, b: string): string {
  return isPostgres() ? `GREATEST(${a}, ${b})` : `MAX(${a}, ${b})`;
}

export function sqlRound2(expr: string): string {
  return isPostgres() ? `ROUND((${expr})::numeric, 2)` : `ROUND(${expr}, 2)`;
}

function getBaseDataDir(): string {
  const customDir = process.env.DATA_DIR?.trim();
  if (customDir) {
    return path.resolve(customDir);
  }
  if (isVercelRuntime()) {
    return path.join('/tmp', 'cleopatra_bazaar_data');
  }
  return path.resolve(process.cwd(), 'data');
}

export function getChatUploadsDir(): string {
  return path.join(getBaseDataDir(), 'chat_uploads');
}

export function getAvatarsDir(): string {
  return path.join(getBaseDataDir(), 'avatars');
}

function ensureLocalStorageDirs(): void {
  for (const dir of [getBaseDataDir(), getChatUploadsDir(), getAvatarsDir()]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

function normalizeParams(params: SqlParam[]): Array<string | number | null> {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });
}

function convertPlaceholdersToPg(sql: string): string {
  let out = '';
  let paramIndex = 1;
  let inSingleQuote = false;
  let inDoubleQuote = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" && !inDoubleQuote) {
      out += ch;
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "'";
        i++;
      } else {
        inSingleQuote = !inSingleQuote;
      }
      continue;
    }
    if (ch === '"' && !inSingleQuote) {
      out += ch;
      if (inDoubleQuote && sql[i + 1] === '"') {
        out += '"';
        i++;
      } else {
        inDoubleQuote = !inDoubleQuote;
      }
      continue;
    }
    if (ch === '?' && !inSingleQuote && !inDoubleQuote) {
      out += `$${paramIndex++}`;
      continue;
    }
    out += ch;
  }

  return out;
}

function makePgExecutor(queryable: Pool | PoolClient): DbExecutor {
  return {
    async get<T>(sql: string, params: SqlParam[] = []): Promise<T | undefined> {
      const pgSql = convertPlaceholdersToPg(sql);
      const res = await queryable.query(pgSql, normalizeParams(params));
      return res.rows[0] as T | undefined;
    },
    async all<T>(sql: string, params: SqlParam[] = []): Promise<T[]> {
      const pgSql = convertPlaceholdersToPg(sql);
      const res = await queryable.query(pgSql, normalizeParams(params));
      return res.rows as T[];
    },
    async run(sql: string, params: SqlParam[] = []): Promise<DbRunResult> {
      const pgSql = convertPlaceholdersToPg(sql);
      const res = await queryable.query(pgSql, normalizeParams(params));
      const firstId =
        res.rows && res.rows[0] && 'id' in res.rows[0] ? Number((res.rows[0] as { id: unknown }).id) : 0;
      return {
        changes: Number(res.rowCount ?? 0),
        lastInsertRowid: Number.isFinite(firstId) ? firstId : 0,
      };
    },
    async insert(sql: string, params: SqlParam[] = []): Promise<number> {
      const trimmed = sql.trim().replace(/;+$/, '');
      const withReturning = /\bRETURNING\b/i.test(trimmed) ? trimmed : `${trimmed} RETURNING id`;
      const pgSql = convertPlaceholdersToPg(withReturning);
      const res = await queryable.query(pgSql, normalizeParams(params));
      const id = res.rows[0]?.id;
      return Number(id ?? 0);
    },
    async exec(sql: string): Promise<void> {
      await queryable.query(sql);
    },
  };
}

function makeSqliteExecutor(sqlite: SqliteDatabaseSync): DbExecutor {
  return {
    async get<T>(sql: string, params: SqlParam[] = []): Promise<T | undefined> {
      return sqlite.prepare(sql).get(...normalizeParams(params)) as T | undefined;
    },
    async all<T>(sql: string, params: SqlParam[] = []): Promise<T[]> {
      return sqlite.prepare(sql).all(...normalizeParams(params)) as T[];
    },
    async run(sql: string, params: SqlParam[] = []): Promise<DbRunResult> {
      const info = sqlite.prepare(sql).run(...normalizeParams(params));
      return {
        changes: Number(info.changes ?? 0),
        lastInsertRowid: Number(info.lastInsertRowid ?? 0),
      };
    },
    async insert(sql: string, params: SqlParam[] = []): Promise<number> {
      const info = sqlite.prepare(sql).run(...normalizeParams(params));
      return Number(info.lastInsertRowid ?? 0);
    },
    async exec(sql: string): Promise<void> {
      sqlite.exec(sql);
    },
  };
}

let pgPool: Pool | null = null;
let sqliteDb: SqliteDatabaseSync | null = null;
let rootExecutor: DbExecutor | null = null;
let initPromise: Promise<void> | null = null;
let sqliteTxTail: Promise<unknown> = Promise.resolve();

const SCHEMA_VERSION = '2026_12_v2';
const PG_INIT_LOCK_KEY = 84729103;

function createPgPool(connectionString: string): Pool {
  const isLocalHost =
    /localhost|127\.0\.0\.1/i.test(connectionString) || /sslmode=disable/i.test(connectionString);
  const pool = new pg.Pool({
    connectionString,
    ssl: isLocalHost ? false : { rejectUnauthorized: false },
    max: isVercelRuntime() ? 5 : 10,
    idleTimeoutMillis: 20000,
    connectionTimeoutMillis: 10000,
  });
  pool.on('error', (err) => {
    console.error('Postgres pool idle error:', err);
  });
  return pool;
}

async function initPostgresSchema(exec: DbExecutor): Promise<void> {
  await exec.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('SUPER_ADMIN', 'ADMIN', 'SELLER')),
      job_title TEXT,
      custom_permissions TEXT NOT NULL DEFAULT '{}',
      commission_rate DOUBLE PRECISION NOT NULL DEFAULT 0,
      fixed_salary DOUBLE PRECISION NOT NULL DEFAULT 0,
      has_salary INTEGER NOT NULL DEFAULT 0,
      has_commission INTEGER NOT NULL DEFAULT 0,
      avatar_url TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      sku TEXT,
      barcode TEXT,
      category TEXT NOT NULL DEFAULT 'عام',
      stock_quantity INTEGER NOT NULL DEFAULT 0,
      low_stock_alert INTEGER NOT NULL DEFAULT 5,
      wholesale_price DOUBLE PRECISION NOT NULL DEFAULT 0,
      min_selling_price DOUBLE PRECISION NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id SERIAL PRIMARY KEY,
      invoice_number INTEGER NOT NULL UNIQUE,
      seller_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      seller_name_snapshot TEXT NOT NULL,
      currency_name TEXT NOT NULL,
      currency_symbol TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invoice_items (
      id SERIAL PRIMARY KEY,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name_snapshot TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_sell_price DOUBLE PRECISION NOT NULL,
      unit_wholesale_price_snapshot DOUBLE PRECISION NOT NULL,
      currency_name TEXT NOT NULL,
      currency_symbol TEXT NOT NULL,
      returned_quantity INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS return_requests (
      id SERIAL PRIMARY KEY,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      invoice_item_id INTEGER NOT NULL REFERENCES invoice_items(id) ON DELETE CASCADE,
      requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      return_quantity INTEGER NOT NULL,
      return_reason TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('PENDING', 'APPROVED', 'REJECTED', 'COMPLETED')),
      created_at TEXT NOT NULL,
      approved_at TEXT,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS damage_logs (
      id SERIAL PRIMARY KEY,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name_snapshot TEXT NOT NULL,
      reported_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      quantity INTEGER NOT NULL,
      unit_wholesale_price_snapshot DOUBLE PRECISION NOT NULL,
      currency_name TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notes (
      id SERIAL PRIMARY KEY,
      author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      content TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS note_reads (
      note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      read_at TEXT NOT NULL,
      PRIMARY KEY (note_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id SERIAL PRIMARY KEY,
      sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      receiver_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      message TEXT NOT NULL,
      reply_to_id INTEGER,
      attachment_name TEXT,
      attachment_type TEXT,
      attachment_url TEXT,
      attachment_size INTEGER,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chat_reads (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      thread_key TEXT NOT NULL,
      last_read_id INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, thread_key)
    );

    CREATE TABLE IF NOT EXISTS damage_reads (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      last_seen_damage_id INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stocktaking_counts (
      id SERIAL PRIMARY KEY,
      product_id INTEGER NOT NULL UNIQUE REFERENCES products(id) ON DELETE CASCADE,
      actual_count INTEGER NOT NULL,
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS currency_exchange_rates (
      currency_name TEXT PRIMARY KEY,
      rate_to_egp DOUBLE PRECISION NOT NULL CHECK(rate_to_egp >= 0),
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bazaar_expenses (
      id SERIAL PRIMARY KEY,
      group_title TEXT NOT NULL DEFAULT 'مصروفات عامة',
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'مصروفات تشغيلية',
      amount_egp DOUBLE PRECISION NOT NULL CHECK(amount_egp > 0),
      expense_date TEXT NOT NULL,
      notes TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS categories (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS suppliers (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT,
      specialty TEXT,
      address TEXT,
      notes TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS supplier_orders (
      id SERIAL PRIMARY KEY,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      item_name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'عام',
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      unit_cost_egp DOUBLE PRECISION NOT NULL DEFAULT 0,
      total_cost_egp DOUBLE PRECISION NOT NULL DEFAULT 0,
      paid_egp DOUBLE PRECISION NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK(status IN ('ORDERED', 'RECEIVED')),
      order_date TEXT NOT NULL,
      expected_date TEXT,
      received_at TEXT,
      notes TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_notifications (
      id SERIAL PRIMARY KEY,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      actor_id INTEGER,
      target_role TEXT NOT NULL DEFAULT 'ALL',
      target_user_id INTEGER,
      peer_id TEXT,
      ref_id INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_notification_cursors (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      last_cleared_id INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_dismissed_alerts (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      dismiss_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, dismiss_key)
    );

    CREATE TABLE IF NOT EXISTS stored_files (
      file_key TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      original_name TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      data_base64 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    ALTER TABLE users ADD COLUMN IF NOT EXISTS fixed_salary DOUBLE PRECISION NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS job_title TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS has_salary INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS has_commission INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;

    ALTER TABLE products ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'عام';
    ALTER TABLE products ADD COLUMN IF NOT EXISTS barcode TEXT;

    ALTER TABLE bazaar_expenses ADD COLUMN IF NOT EXISTS group_title TEXT NOT NULL DEFAULT 'مصروفات عامة';

    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS reply_to_id INTEGER;
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attachment_name TEXT;
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attachment_type TEXT;
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attachment_url TEXT;
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attachment_size INTEGER;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
  `);
}

async function initSqliteSchema(sqlite: SqliteDatabaseSync, exec: DbExecutor): Promise<void> {
  await exec.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('SUPER_ADMIN', 'ADMIN', 'SELLER')),
      custom_permissions TEXT NOT NULL DEFAULT '{}',
      commission_rate REAL NOT NULL DEFAULT 0,
      fixed_salary REAL NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      sku TEXT,
      category TEXT NOT NULL DEFAULT 'عام',
      stock_quantity INTEGER NOT NULL DEFAULT 0,
      low_stock_alert INTEGER NOT NULL DEFAULT 5,
      wholesale_price REAL NOT NULL DEFAULT 0,
      min_selling_price REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number INTEGER NOT NULL UNIQUE,
      seller_id INTEGER,
      seller_name_snapshot TEXT NOT NULL,
      currency_name TEXT NOT NULL,
      currency_symbol TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (seller_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      product_id INTEGER,
      product_name_snapshot TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_sell_price REAL NOT NULL,
      unit_wholesale_price_snapshot REAL NOT NULL,
      currency_name TEXT NOT NULL,
      currency_symbol TEXT NOT NULL,
      returned_quantity INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS return_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      invoice_item_id INTEGER NOT NULL,
      requested_by INTEGER,
      approved_by INTEGER,
      return_quantity INTEGER NOT NULL,
      return_reason TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('PENDING', 'APPROVED', 'REJECTED', 'COMPLETED')),
      created_at TEXT NOT NULL,
      approved_at TEXT,
      completed_at TEXT,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
      FOREIGN KEY (invoice_item_id) REFERENCES invoice_items(id) ON DELETE CASCADE,
      FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS damage_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER,
      product_name_snapshot TEXT NOT NULL,
      reported_by INTEGER,
      quantity INTEGER NOT NULL,
      unit_wholesale_price_snapshot REAL NOT NULL,
      currency_name TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
      FOREIGN KEY (reported_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      author_id INTEGER,
      target_user_id INTEGER,
      content TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (target_user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS note_reads (
      note_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      read_at TEXT NOT NULL,
      PRIMARY KEY (note_id, user_id),
      FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sender_id INTEGER NOT NULL,
      receiver_id INTEGER,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS chat_reads (
      user_id INTEGER NOT NULL,
      thread_key TEXT NOT NULL,
      last_read_id INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, thread_key),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS damage_reads (
      user_id INTEGER PRIMARY KEY,
      last_seen_damage_id INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stocktaking_counts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL UNIQUE,
      actual_count INTEGER NOT NULL,
      updated_by INTEGER,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS currency_exchange_rates (
      currency_name TEXT PRIMARY KEY,
      rate_to_egp REAL NOT NULL CHECK(rate_to_egp >= 0),
      updated_by INTEGER,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS bazaar_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_title TEXT NOT NULL DEFAULT 'مصروفات عامة',
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'مصروفات تشغيلية',
      amount_egp REAL NOT NULL CHECK(amount_egp > 0),
      expense_date TEXT NOT NULL,
      notes TEXT,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT,
      specialty TEXT,
      address TEXT,
      notes TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS supplier_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_id INTEGER NOT NULL,
      product_id INTEGER,
      item_name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'عام',
      quantity INTEGER NOT NULL CHECK(quantity > 0),
      unit_cost_egp REAL NOT NULL DEFAULT 0,
      total_cost_egp REAL NOT NULL DEFAULT 0,
      paid_egp REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK(status IN ('ORDERED', 'RECEIVED')),
      order_date TEXT NOT NULL,
      expected_date TEXT,
      received_at TEXT,
      notes TEXT,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS activity_notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      actor_id INTEGER,
      target_role TEXT NOT NULL DEFAULT 'ALL',
      target_user_id INTEGER,
      peer_id TEXT,
      ref_id INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_notification_cursors (
      user_id INTEGER PRIMARY KEY,
      last_cleared_id INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_dismissed_alerts (
      user_id INTEGER NOT NULL,
      dismiss_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, dismiss_key),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stored_files (
      file_key TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      original_name TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      data_base64 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  const ensureSqliteColumn = (tableName: string, columnName: string, definitionSql: string) => {
    const cols = sqlite.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === columnName)) {
      sqlite.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definitionSql};`);
    }
  };

  ensureSqliteColumn('users', 'fixed_salary', 'REAL NOT NULL DEFAULT 0');
  ensureSqliteColumn('users', 'job_title', 'TEXT');
  ensureSqliteColumn('users', 'has_salary', 'INTEGER NOT NULL DEFAULT 0');
  ensureSqliteColumn('users', 'has_commission', 'INTEGER NOT NULL DEFAULT 0');
  ensureSqliteColumn('users', 'avatar_url', 'TEXT');

  ensureSqliteColumn('products', 'category', "TEXT NOT NULL DEFAULT 'عام'");
  ensureSqliteColumn('products', 'barcode', 'TEXT');
  ensureSqliteColumn('bazaar_expenses', 'group_title', "TEXT NOT NULL DEFAULT 'مصروفات عامة'");
  ensureSqliteColumn('chat_messages', 'reply_to_id', 'INTEGER');
  ensureSqliteColumn('chat_messages', 'attachment_name', 'TEXT');
  ensureSqliteColumn('chat_messages', 'attachment_type', 'TEXT');
  ensureSqliteColumn('chat_messages', 'attachment_url', 'TEXT');
  ensureSqliteColumn('chat_messages', 'attachment_size', 'INTEGER');

  // Legacy SQLite foreign key upgrade if old schema lacked ON DELETE SET NULL
  const invTableSqlRow = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'invoices'")
    .get() as { sql?: string } | undefined;

  if (invTableSqlRow?.sql && !invTableSqlRow.sql.includes('ON DELETE SET NULL')) {
    sqlite.exec('PRAGMA foreign_keys = OFF;');
    sqlite.exec('BEGIN;');
    try {
      sqlite.exec(`
        CREATE TABLE invoices_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          invoice_number INTEGER NOT NULL UNIQUE,
          seller_id INTEGER,
          seller_name_snapshot TEXT NOT NULL,
          currency_name TEXT NOT NULL,
          currency_symbol TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (seller_id) REFERENCES users(id) ON DELETE SET NULL
        );
        INSERT INTO invoices_new SELECT id, invoice_number, seller_id, seller_name_snapshot, currency_name, currency_symbol, created_at FROM invoices;
        DROP TABLE invoices;
        ALTER TABLE invoices_new RENAME TO invoices;

        CREATE TABLE return_requests_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          invoice_id INTEGER NOT NULL,
          invoice_item_id INTEGER NOT NULL,
          requested_by INTEGER,
          approved_by INTEGER,
          return_quantity INTEGER NOT NULL,
          return_reason TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('PENDING', 'APPROVED', 'REJECTED', 'COMPLETED')),
          created_at TEXT NOT NULL,
          approved_at TEXT,
          completed_at TEXT,
          FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
          FOREIGN KEY (invoice_item_id) REFERENCES invoice_items(id) ON DELETE CASCADE,
          FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL,
          FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
        );
        INSERT INTO return_requests_new SELECT id, invoice_id, invoice_item_id, requested_by, approved_by, return_quantity, return_reason, status, created_at, approved_at, completed_at FROM return_requests;
        DROP TABLE return_requests;
        ALTER TABLE return_requests_new RENAME TO return_requests;

        CREATE TABLE damage_logs_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          product_id INTEGER,
          product_name_snapshot TEXT NOT NULL,
          reported_by INTEGER,
          quantity INTEGER NOT NULL,
          unit_wholesale_price_snapshot REAL NOT NULL,
          currency_name TEXT NOT NULL,
          reason TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
          FOREIGN KEY (reported_by) REFERENCES users(id) ON DELETE SET NULL
        );
        INSERT INTO damage_logs_new SELECT id, product_id, product_name_snapshot, reported_by, quantity, unit_wholesale_price_snapshot, currency_name, reason, created_at FROM damage_logs;
        DROP TABLE damage_logs;
        ALTER TABLE damage_logs_new RENAME TO damage_logs;

        CREATE TABLE notes_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          author_id INTEGER,
          target_user_id INTEGER,
          content TEXT NOT NULL,
          is_read INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE SET NULL,
          FOREIGN KEY (target_user_id) REFERENCES users(id) ON DELETE SET NULL
        );
        INSERT INTO notes_new SELECT id, author_id, target_user_id, content, is_read, created_at FROM notes;
        DROP TABLE notes;
        ALTER TABLE notes_new RENAME TO notes;

        CREATE TABLE chat_messages_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sender_id INTEGER NOT NULL,
          receiver_id INTEGER,
          message TEXT NOT NULL,
          is_read INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE SET NULL
        );
        INSERT INTO chat_messages_new SELECT id, sender_id, receiver_id, message, is_read, created_at FROM chat_messages;
        DROP TABLE chat_messages;
        ALTER TABLE chat_messages_new RENAME TO chat_messages;

        CREATE TABLE stocktaking_counts_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          product_id INTEGER NOT NULL UNIQUE,
          actual_count INTEGER NOT NULL,
          updated_by INTEGER,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
          FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
        );
        INSERT INTO stocktaking_counts_new SELECT id, product_id, actual_count, updated_by, updated_at FROM stocktaking_counts;
        DROP TABLE stocktaking_counts;
        ALTER TABLE stocktaking_counts_new RENAME TO stocktaking_counts;
      `);
      sqlite.exec('COMMIT;');
    } catch (err) {
      sqlite.exec('ROLLBACK;');
      throw err;
    } finally {
      sqlite.exec('PRAGMA foreign_keys = ON;');
    }
  }

  await exec.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);');
}

async function seedPostSchemaData(exec: DbExecutor): Promise<void> {
  await exec.exec(`
    UPDATE users
    SET
      has_salary = CASE WHEN fixed_salary > 0 THEN 1 ELSE has_salary END,
      has_commission = CASE WHEN commission_rate > 0 THEN 1 ELSE has_commission END
    WHERE (has_salary = 0 AND fixed_salary > 0)
       OR (has_commission = 0 AND commission_rate > 0);
  `);

  const missingSkuRows = await exec.all<{ id: number }>(
    "SELECT id FROM products WHERE sku IS NULL OR TRIM(sku) = ''"
  );
  for (const row of missingSkuRows) {
    await exec.run('UPDATE products SET sku = ? WHERE id = ?', [generateProductSku(row.id), row.id]);
  }

  const missingBarcodeRows = await exec.all<{ id: number }>(
    "SELECT id FROM products WHERE barcode IS NULL OR TRIM(barcode) = ''"
  );
  for (const row of missingBarcodeRows) {
    await exec.run('UPDATE products SET barcode = ? WHERE id = ?', [generateProductBarcode(row.id), row.id]);
  }

  const seedCategoryNow = new Date().toISOString();
  await exec.run('INSERT INTO categories (name, created_at) VALUES (?, ?) ON CONFLICT(name) DO NOTHING', [
    'عام',
    seedCategoryNow,
  ]);
  const existingProductCategories = await exec.all<{ name: string }>(
    "SELECT DISTINCT TRIM(category) AS name FROM products WHERE category IS NOT NULL AND TRIM(category) <> ''"
  );
  for (const cat of existingProductCategories) {
    await exec.run('INSERT INTO categories (name, created_at) VALUES (?, ?) ON CONFLICT(name) DO NOTHING', [
      cat.name,
      seedCategoryNow,
    ]);
  }

  // Persist fallback session signing secret in DB so serverless cold starts share the same secret
  if (!hasEnvSessionSecret()) {
    const existingSecretRow = await exec.get<{ value: string }>(
      "SELECT value FROM app_settings WHERE key = 'session_secret'"
    );
    if (existingSecretRow?.value) {
      setRuntimeSessionSecret(existingSecretRow.value);
    } else {
      const generatedSecret = crypto.randomBytes(32).toString('hex');
      const now = new Date().toISOString();
      await exec.run(
        'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING',
        ['session_secret', generatedSecret, now]
      );
      const persisted = await exec.get<{ value: string }>(
        "SELECT value FROM app_settings WHERE key = 'session_secret'"
      );
      setRuntimeSessionSecret(persisted?.value || generatedSecret);
    }
  }
}

export async function ensureDbReady(): Promise<void> {
  const pgUrl = resolvePostgresUrl();
  if (!pgUrl && isVercelRuntime()) {
    throw new Error('PERSISTENT_DB_REQUIRED_ON_VERCEL');
  }

  if (!initPromise) {
    initPromise = (async () => {
      if (pgUrl) {
        const pool = createPgPool(pgUrl);
        const client = await pool.connect();
        try {
          const clientExec = makePgExecutor(client);
          const reg = await client.query<{
            settings_tbl: string | null;
            users_tbl: string | null;
            files_tbl: string | null;
          }>(
            "SELECT to_regclass('public.app_settings') AS settings_tbl, to_regclass('public.users') AS users_tbl, to_regclass('public.stored_files') AS files_tbl"
          );
          const tablesExist = Boolean(
            reg.rows[0]?.settings_tbl && reg.rows[0]?.users_tbl && reg.rows[0]?.files_tbl
          );

          let needsFullInit = !tablesExist;
          if (tablesExist) {
            const metaRows = await clientExec.all<{ key: string; value: string }>(
              "SELECT key, value FROM app_settings WHERE key IN ('schema_version', 'session_secret')"
            );
            const meta = new Map(metaRows.map((r) => [r.key, r.value]));
            const secretVal = meta.get('session_secret');
            if (secretVal && !hasEnvSessionSecret()) {
              setRuntimeSessionSecret(secretVal);
            }
            if (meta.get('schema_version') === SCHEMA_VERSION && (hasEnvSessionSecret() || Boolean(secretVal))) {
              needsFullInit = false;
            } else {
              needsFullInit = true;
            }
          }

          if (needsFullInit) {
            await client.query(`SELECT pg_advisory_lock(${PG_INIT_LOCK_KEY})`);
            try {
              await initPostgresSchema(clientExec);
              await seedPostSchemaData(clientExec);
              await clientExec.run(
                `INSERT INTO app_settings (key, value, updated_at)
                 VALUES (?, ?, ?)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
                ['schema_version', SCHEMA_VERSION, new Date().toISOString()]
              );
            } finally {
              await client.query(`SELECT pg_advisory_unlock(${PG_INIT_LOCK_KEY})`).catch(() => {});
            }
          }

          pgPool = pool;
          rootExecutor = makePgExecutor(pool);
        } catch (err) {
          await pool.end().catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      } else {
        ensureLocalStorageDirs();
        const dbPath = path.join(getBaseDataDir(), 'cleopatra_bazaar.sqlite');
        const { DatabaseSync } = await import('node:sqlite');
        const sqlite = new DatabaseSync(dbPath) as unknown as SqliteDatabaseSync;
        const exec = makeSqliteExecutor(sqlite);
        await initSqliteSchema(sqlite, exec);
        await seedPostSchemaData(exec);
        sqliteDb = sqlite;
        rootExecutor = exec;
      }
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  await initPromise;
}

async function getExec(): Promise<DbExecutor> {
  await ensureDbReady();
  if (!rootExecutor) {
    throw new Error('Database executor failed to initialize');
  }
  return rootExecutor;
}

export async function dbGet<T = Record<string, unknown>>(
  sql: string,
  params: SqlParam[] = []
): Promise<T | undefined> {
  const exec = await getExec();
  return exec.get<T>(sql, params);
}

export async function dbAll<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
  const exec = await getExec();
  return exec.all<T>(sql, params);
}

export async function dbRun(sql: string, params: SqlParam[] = []): Promise<DbRunResult> {
  const exec = await getExec();
  return exec.run(sql, params);
}

export async function dbInsert(sql: string, params: SqlParam[] = []): Promise<number> {
  const exec = await getExec();
  return exec.insert(sql, params);
}

export async function dbExec(sql: string): Promise<void> {
  const exec = await getExec();
  return exec.exec(sql);
}

export async function withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
  await ensureDbReady();

  if (isPostgres() && pgPool) {
    const client = await pgPool.connect();
    const txExec = makePgExecutor(client);
    try {
      await client.query('BEGIN');
      const result = await fn(txExec);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      client.release();
    }
  }

  if (!sqliteDb) {
    throw new Error('SQLite database is not initialized');
  }
  const sqlite = sqliteDb;
  const runTx = async (): Promise<T> => {
    const txExec = makeSqliteExecutor(sqlite);
    sqlite.exec('BEGIN');
    try {
      const result = await fn(txExec);
      sqlite.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        sqlite.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  };

  const next = sqliteTxTail.then(runTx, runTx);
  sqliteTxTail = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export function parsePermissions(raw: string | null | undefined): SellerPermissions {
  const defaults: SellerPermissions = {
    can_view_stock: true,
    can_sell: true,
    can_report_damage: true,
    can_request_return: true,
    can_use_notes_chat: true,
  };
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Partial<SellerPermissions>;
    return {
      can_view_stock: parsed.can_view_stock !== undefined ? Boolean(parsed.can_view_stock) : defaults.can_view_stock,
      can_sell: parsed.can_sell !== undefined ? Boolean(parsed.can_sell) : defaults.can_sell,
      can_report_damage: parsed.can_report_damage !== undefined ? Boolean(parsed.can_report_damage) : defaults.can_report_damage,
      can_request_return: parsed.can_request_return !== undefined ? Boolean(parsed.can_request_return) : defaults.can_request_return,
      can_use_notes_chat: parsed.can_use_notes_chat !== undefined ? Boolean(parsed.can_use_notes_chat) : defaults.can_use_notes_chat,
    };
  } catch {
    return defaults;
  }
}

export function generateProductSku(productId: number): string {
  return `CB-${String(productId).padStart(4, '0')}`;
}

export function generateProductBarcode(productId: number): string {
  return `200000${String(productId).padStart(6, '0')}`;
}

export async function getNextProductSku(): Promise<string> {
  const maxProd = await dbGet<{ max_id: number }>('SELECT COALESCE(MAX(id), 0) AS max_id FROM products');
  let seqVal = 0;
  if (isPostgres()) {
    try {
      const seqRow = await dbGet<{ last_value: number; is_called: boolean }>(
        'SELECT last_value, is_called FROM products_id_seq'
      );
      if (seqRow) {
        seqVal = seqRow.is_called ? Number(seqRow.last_value ?? 0) : 0;
      }
    } catch {
      seqVal = 0;
    }
  } else {
    try {
      const seqRow = await dbGet<{ seq?: number }>(
        "SELECT COALESCE(seq, 0) AS seq FROM sqlite_sequence WHERE name = 'products'"
      );
      seqVal = Number(seqRow?.seq ?? 0);
    } catch {
      seqVal = 0;
    }
  }
  const nextId = Math.max(Number(maxProd?.max_id ?? 0), seqVal) + 1;
  return generateProductSku(nextId);
}

export async function getNextInvoiceNumber(): Promise<number> {
  const row = await dbGet<{ max_num: number }>('SELECT COALESCE(MAX(invoice_number), 1000) AS max_num FROM invoices');
  return Number(row?.max_num ?? 1000) + 1;
}
