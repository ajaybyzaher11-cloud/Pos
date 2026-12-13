import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type { SellerPermissions } from '../src/types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export const CHAT_UPLOADS_DIR = path.join(DATA_DIR, 'chat_uploads');
if (!fs.existsSync(CHAT_UPLOADS_DIR)) {
  fs.mkdirSync(CHAT_UPLOADS_DIR, { recursive: true });
}

export const AVATARS_DIR = path.join(DATA_DIR, 'avatars');
if (!fs.existsSync(AVATARS_DIR)) {
  fs.mkdirSync(AVATARS_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'cleopatra_bazaar.sqlite');

export const db = new DatabaseSync(DB_PATH);

db.exec(`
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
`);

function ensureColumn(tableName: string, columnName: string, definitionSql: string) {
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definitionSql};`);
  }
}

ensureColumn('users', 'fixed_salary', 'REAL NOT NULL DEFAULT 0');
ensureColumn('users', 'job_title', 'TEXT');
ensureColumn('users', 'has_salary', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'has_commission', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'avatar_url', 'TEXT');

db.exec(`
  UPDATE users
  SET
    has_salary = CASE WHEN fixed_salary > 0 THEN 1 ELSE has_salary END,
    has_commission = CASE WHEN commission_rate > 0 THEN 1 ELSE has_commission END
  WHERE (has_salary = 0 AND fixed_salary > 0)
     OR (has_commission = 0 AND commission_rate > 0);
`);

ensureColumn('products', 'category', "TEXT NOT NULL DEFAULT 'عام'");
ensureColumn('products', 'barcode', 'TEXT');
ensureColumn('bazaar_expenses', 'group_title', "TEXT NOT NULL DEFAULT 'مصروفات عامة'");
ensureColumn('chat_messages', 'reply_to_id', 'INTEGER');
ensureColumn('chat_messages', 'attachment_name', 'TEXT');
ensureColumn('chat_messages', 'attachment_type', 'TEXT');
ensureColumn('chat_messages', 'attachment_url', 'TEXT');
ensureColumn('chat_messages', 'attachment_size', 'INTEGER');

// Safe one-time schema migration for existing DBs so permanent user deletion preserves historical data
const invTableSqlRow = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'invoices'")
  .get() as { sql?: string } | undefined;

if (invTableSqlRow?.sql && !invTableSqlRow.sql.includes('ON DELETE SET NULL')) {
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN;');
  try {
    db.exec(`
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
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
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

export function getNextProductSku(): string {
  const maxProd = db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM products').get() as { max_id: number };
  const seqRow = db
    .prepare("SELECT COALESCE(seq, 0) AS seq FROM sqlite_sequence WHERE name = 'products'")
    .get() as { seq?: number } | undefined;
  const nextId = Math.max(maxProd?.max_id ?? 0, seqRow?.seq ?? 0) + 1;
  return generateProductSku(nextId);
}

// Ensure any existing products without a code or barcode receive their immutable auto-generated values
const missingSkuRows = db
  .prepare("SELECT id FROM products WHERE sku IS NULL OR TRIM(sku) = ''")
  .all() as Array<{ id: number }>;
for (const row of missingSkuRows) {
  db.prepare('UPDATE products SET sku = ? WHERE id = ?').run(generateProductSku(row.id), row.id);
}

const missingBarcodeRows = db
  .prepare("SELECT id FROM products WHERE barcode IS NULL OR TRIM(barcode) = ''")
  .all() as Array<{ id: number }>;
for (const row of missingBarcodeRows) {
  db.prepare('UPDATE products SET barcode = ? WHERE id = ?').run(generateProductBarcode(row.id), row.id);
}

db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);');

// Seed categories from existing products plus default 'عام'
const seedCategoryNow = new Date().toISOString();
db.prepare('INSERT OR IGNORE INTO categories (name, created_at) VALUES (?, ?)').run('عام', seedCategoryNow);
const existingProductCategories = db
  .prepare("SELECT DISTINCT TRIM(category) AS name FROM products WHERE category IS NOT NULL AND TRIM(category) <> ''")
  .all() as Array<{ name: string }>;
for (const cat of existingProductCategories) {
  db.prepare('INSERT OR IGNORE INTO categories (name, created_at) VALUES (?, ?)').run(cat.name, seedCategoryNow);
}

export function getNextInvoiceNumber(): number {
  const row = db.prepare('SELECT COALESCE(MAX(invoice_number), 1000) AS max_num FROM invoices').get() as { max_num: number };
  return (row?.max_num ?? 1000) + 1;
}
