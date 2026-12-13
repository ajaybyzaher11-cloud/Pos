import { db, parsePermissions } from './db.ts';
import type {
  BazaarExpense,
  BestSellerRow,
  BestSellersPeriod,
  BestSellersReport,
  CategoryItem,
  ChatMessage,
  ChatUnreadSummary,
  CurrencyExchangeRate,
  CurrencySummaryAdmin,
  DailyCommissionReport,
  DailyCommissionSellerRow,
  DamageLogAdmin,
  DamageLogSeller,
  DashboardChartPoint,
  DashboardData,
  Invoice,
  InvoiceItemAdmin,
  InvoiceItemSeller,
  InvoiceStatusLabel,
  LiveNotification,
  NoteItem,
  ProductAdmin,
  ProductSeller,
  PublicUser,
  ReportPeriodMode,
  ReturnRequest,
  SellerPermissions,
  SellerPayoutSummary,
  StocktakingRow,
  SuperAdminCurrencyBreakdown,
  SuperAdminInvoiceCommission,
  SuperAdminProfitSummary,
  SuperAdminSoldProductSummary,
  SupplierItem,
  SupplierOrderItem,
  SuppliersDashboardData,
  TopSellingProduct,
  UserRole,
} from '../src/types.ts';

interface DbUserRow {
  id: number;
  name: string;
  username: string;
  password_hash: string;
  role: UserRole;
  job_title?: string | null;
  custom_permissions: string;
  commission_rate: number;
  fixed_salary: number;
  has_salary?: number;
  has_commission?: number;
  avatar_url: string | null;
  is_active: number;
  created_at: string;
}

export function toPublicUser(row: DbUserRow): PublicUser {
  const fixedSalary = Number(row.fixed_salary ?? 0);
  const commissionRate = Number(row.commission_rate ?? 0);
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    role: row.role,
    job_title: row.job_title ?? null,
    custom_permissions: parsePermissions(row.custom_permissions),
    commission_rate: commissionRate,
    fixed_salary: fixedSalary,
    has_salary: Boolean(row.has_salary) || fixedSalary > 0,
    has_commission: Boolean(row.has_commission) || commissionRate > 0,
    avatar_url: row.avatar_url ?? null,
    is_active: Boolean(row.is_active),
    created_at: row.created_at,
  };
}

export function getUserById(userId: number): DbUserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as DbUserRow | undefined;
}

export function listProducts(role: UserRole, canViewStock = true): ProductAdmin[] | ProductSeller[] {
  if (role === 'SELLER') {
    const rows = db
      .prepare(
        "SELECT id, name, sku, barcode, COALESCE(NULLIF(TRIM(category), ''), 'عام') AS category, stock_quantity, low_stock_alert, min_selling_price, created_at, updated_at FROM products ORDER BY id DESC"
      )
      .all() as unknown as Array<Omit<ProductSeller, 'stock_quantity'> & { stock_quantity: number }>;
    if (!canViewStock) {
      return rows.map((r) => ({
        ...r,
        in_stock: r.stock_quantity > 0,
        stock_quantity: null,
      }));
    }
    return rows.map((r) => ({
      ...r,
      in_stock: r.stock_quantity > 0,
    }));
  }
  const rows = db
    .prepare(
      "SELECT id, name, sku, barcode, COALESCE(NULLIF(TRIM(category), ''), 'عام') AS category, stock_quantity, low_stock_alert, wholesale_price, min_selling_price, created_at, updated_at FROM products ORDER BY id DESC"
    )
    .all() as unknown as ProductAdmin[];
  return rows;
}

export function listInvoices(role: UserRole, userId: number, filterSellerId?: number): Invoice[] {
  let sql = `
    SELECT i.id, i.invoice_number, i.seller_id, i.seller_name_snapshot AS seller_name,
           i.currency_name, i.currency_symbol, i.created_at
    FROM invoices i
  `;
  const params: Array<string | number> = [];
  if (role === 'SELLER') {
    sql += ' WHERE i.seller_id = ?';
    params.push(userId);
  } else if (filterSellerId) {
    sql += ' WHERE i.seller_id = ?';
    params.push(filterSellerId);
  }
  sql += ' ORDER BY i.invoice_number ASC LIMIT 1000';

  const invoiceRows = db.prepare(sql).all(...params) as Array<{
    id: number;
    invoice_number: number;
    seller_id: number;
    seller_name: string;
    currency_name: string;
    currency_symbol: string;
    created_at: string;
  }>;

  if (invoiceRows.length === 0) return [];

  const ids = invoiceRows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');

  const itemSelect =
    role === 'SELLER'
      ? `SELECT id, invoice_id, product_id, product_name_snapshot, quantity, unit_sell_price, currency_name, currency_symbol, returned_quantity FROM invoice_items WHERE invoice_id IN (${placeholders}) ORDER BY id ASC`
      : `SELECT id, invoice_id, product_id, product_name_snapshot, quantity, unit_sell_price, unit_wholesale_price_snapshot, currency_name, currency_symbol, returned_quantity FROM invoice_items WHERE invoice_id IN (${placeholders}) ORDER BY id ASC`;

  const items = db.prepare(itemSelect).all(...ids) as unknown as Array<InvoiceItemAdmin | InvoiceItemSeller>;

  const returnReasonsRows = db
    .prepare(
      `SELECT invoice_id, return_reason, status FROM return_requests WHERE invoice_id IN (${placeholders}) AND status IN ('PENDING', 'APPROVED', 'COMPLETED')`
    )
    .all(...ids) as Array<{ invoice_id: number; return_reason: string; status: string }>;

  const itemsByInvoice = new Map<number, Array<InvoiceItemAdmin | InvoiceItemSeller>>();
  for (const item of items) {
    const arr = itemsByInvoice.get(item.invoice_id) ?? [];
    arr.push(item);
    itemsByInvoice.set(item.invoice_id, arr);
  }

  const reasonsByInvoice = new Map<number, string[]>();
  for (const rr of returnReasonsRows) {
    const arr = reasonsByInvoice.get(rr.invoice_id) ?? [];
    arr.push(rr.return_reason);
    reasonsByInvoice.set(rr.invoice_id, arr);
  }

  return invoiceRows.map((inv) => {
    const invItems = itemsByInvoice.get(inv.id) ?? [];
    let grossTotal = 0;
    let netTotal = 0;
    let activeItemsCount = 0;
    let totalReturned = 0;
    for (const item of invItems) {
      grossTotal += item.unit_sell_price * item.quantity;
      const activeQty = Math.max(0, item.quantity - item.returned_quantity);
      netTotal += item.unit_sell_price * activeQty;
      activeItemsCount += activeQty;
      totalReturned += item.returned_quantity;
    }
    const statusLabel: InvoiceStatusLabel =
      totalReturned === 0 ? 'مكتملة' : activeItemsCount === 0 ? 'مسترجعة بالكامل' : 'مرتجع جزئي';
    return {
      ...inv,
      items: invItems,
      gross_total: Number(grossTotal.toFixed(2)),
      net_total: Number(netTotal.toFixed(2)),
      active_items_count: activeItemsCount,
      status_label: statusLabel,
      return_reasons: role === 'SELLER' ? [] : reasonsByInvoice.get(inv.id) ?? [],
    };
  });
}

export function listReturnRequests(role: UserRole, userId: number): ReturnRequest[] {
  let sql = `
    SELECT
      rr.id,
      rr.invoice_id,
      inv.invoice_number,
      rr.invoice_item_id,
      ii.product_name_snapshot,
      inv.seller_id,
      inv.seller_name_snapshot AS seller_name,
      rr.requested_by,
      COALESCE(req_u.name, inv.seller_name_snapshot, 'حساب محذوف') AS requested_by_name,
      rr.approved_by,
      app_u.name AS approved_by_name,
      rr.return_quantity,
      rr.return_reason,
      ii.unit_sell_price,
      ii.currency_name,
      ii.currency_symbol,
      rr.status,
      rr.created_at,
      rr.approved_at,
      rr.completed_at
    FROM return_requests rr
    JOIN invoices inv ON inv.id = rr.invoice_id
    JOIN invoice_items ii ON ii.id = rr.invoice_item_id
    LEFT JOIN users req_u ON req_u.id = rr.requested_by
    LEFT JOIN users app_u ON app_u.id = rr.approved_by
  `;
  const params: Array<number> = [];
  if (role === 'SELLER') {
    sql += ' WHERE (rr.requested_by = ? OR inv.seller_id = ?)';
    params.push(userId, userId);
  }
  sql += ' ORDER BY rr.id DESC LIMIT 200';
  return db.prepare(sql).all(...params) as unknown as ReturnRequest[];
}

export function listDamageLogs(role: UserRole): DamageLogAdmin[] | DamageLogSeller[] {
  if (role === 'SELLER') {
    return db
      .prepare(
        `SELECT dl.id, dl.product_id, dl.product_name_snapshot, dl.reported_by,
                COALESCE(u.name, 'حساب محذوف') AS reporter_name, dl.quantity, dl.reason, dl.created_at
         FROM damage_logs dl
         LEFT JOIN users u ON u.id = dl.reported_by
         ORDER BY dl.id DESC LIMIT 200`
      )
      .all() as unknown as DamageLogSeller[];
  }
  return db
    .prepare(
      `SELECT dl.id, dl.product_id, dl.product_name_snapshot, dl.reported_by,
              COALESCE(u.name, 'حساب محذوف') AS reporter_name, dl.quantity, dl.unit_wholesale_price_snapshot,
              ROUND(dl.quantity * dl.unit_wholesale_price_snapshot, 2) AS total_wholesale_cost,
              dl.currency_name, dl.reason, dl.created_at
       FROM damage_logs dl
       LEFT JOIN users u ON u.id = dl.reported_by
       ORDER BY dl.id DESC LIMIT 200`
    )
    .all() as unknown as DamageLogAdmin[];
}

export function listNotesForUser(role: UserRole, userId: number): NoteItem[] {
  const rows = db
    .prepare(
      `SELECT n.id, n.author_id, COALESCE(u.name, 'حساب محذوف') AS author_name, COALESCE(u.role, 'SELLER') AS author_role,
              u.avatar_url AS author_avatar_url,
              n.target_user_id, tu.name AS target_user_name, n.content, n.is_read, n.created_at
       FROM notes n
       LEFT JOIN users u ON u.id = n.author_id
       LEFT JOIN users tu ON tu.id = n.target_user_id
       ORDER BY n.id DESC LIMIT 150`
    )
    .all() as Array<{
    id: number;
    author_id: number;
    author_name: string;
    author_role: UserRole;
    author_avatar_url: string | null;
    target_user_id: number | null;
    target_user_name: string | null;
    content: string;
    is_read: number;
    created_at: string;
  }>;

  const reads = db
    .prepare(
      `SELECT nr.note_id, nr.user_id, u.name AS user_name
       FROM note_reads nr
       JOIN users u ON u.id = nr.user_id`
    )
    .all() as Array<{
    note_id: number;
    user_id: number;
    user_name: string;
  }>;
  const readUsersMap = new Map<number, Map<number, string>>();
  for (const r of reads) {
    const m = readUsersMap.get(r.note_id) ?? new Map<number, string>();
    m.set(r.user_id, r.user_name);
    readUsersMap.set(r.note_id, m);
  }

  return rows
    .filter((n) => {
      if (role === 'SUPER_ADMIN' || role === 'ADMIN') return true;
      // Seller sees: notes written by Admins/Super Admins that target ALL (null) or target THIS seller, plus notes written by THIS seller
      if (n.author_id === userId) return true;
      if (n.author_role === 'SUPER_ADMIN' || n.author_role === 'ADMIN') {
        return n.target_user_id === null || n.target_user_id === userId;
      }
      return false;
    })
    .map((n) => {
      const readers = readUsersMap.get(n.id);
      const readByMe = readers ? readers.has(userId) : false;
      return {
        ...n,
        is_read: Boolean(n.is_read) || (readers ? readers.size > 0 : false),
        read_by_current_user: readByMe,
        read_count: readers ? readers.size : 0,
        read_by_names: role === 'SELLER' ? [] : readers ? Array.from(readers.values()) : [],
      };
    });
}

interface RawChatRow {
  id: number;
  sender_id: number;
  sender_name: string;
  sender_role: UserRole;
  sender_avatar_url: string | null;
  receiver_id: number | null;
  message: string;
  reply_to_id: number | null;
  attachment_name: string | null;
  attachment_type: string | null;
  attachment_url: string | null;
  attachment_size: number | null;
  is_read: number;
  created_at: string;
  parent_sender_id: number | null;
  parent_sender_name: string | null;
  parent_message: string | null;
  parent_attachment_name: string | null;
  parent_attachment_type: string | null;
}

function mapChatRow(row: RawChatRow): ChatMessage {
  return {
    id: row.id,
    sender_id: row.sender_id,
    sender_name: row.sender_name,
    sender_role: row.sender_role,
    sender_avatar_url: row.sender_avatar_url ?? null,
    receiver_id: row.receiver_id,
    message: row.message,
    reply_to_id: row.reply_to_id,
    reply_to:
      row.reply_to_id && row.parent_sender_id !== null
        ? {
            id: row.reply_to_id,
            sender_id: row.parent_sender_id,
            sender_name: row.parent_sender_name ?? 'مستخدم',
            message: row.parent_message ?? '',
            attachment_name: row.parent_attachment_name,
            attachment_type: row.parent_attachment_type,
          }
        : null,
    attachment_name: row.attachment_name,
    attachment_type: row.attachment_type,
    attachment_url: row.attachment_url,
    attachment_size: row.attachment_size,
    is_read: Boolean(row.is_read),
    created_at: row.created_at,
  };
}

export function listChatMessages(userId: number, peerId: number | null): ChatMessage[] {
  const selectSql = `
    SELECT cm.id, cm.sender_id, u.name AS sender_name, u.role AS sender_role,
           u.avatar_url AS sender_avatar_url,
           cm.receiver_id, cm.message, cm.reply_to_id,
           cm.attachment_name, cm.attachment_type, cm.attachment_url, cm.attachment_size,
           cm.is_read, cm.created_at,
           pm.sender_id AS parent_sender_id, pu.name AS parent_sender_name,
           pm.message AS parent_message, pm.attachment_name AS parent_attachment_name,
           pm.attachment_type AS parent_attachment_type
    FROM chat_messages cm
    JOIN users u ON u.id = cm.sender_id
    LEFT JOIN chat_messages pm ON pm.id = cm.reply_to_id
    LEFT JOIN users pu ON pu.id = pm.sender_id
  `;
  if (peerId === null) {
    const rows = db
      .prepare(`${selectSql} WHERE cm.receiver_id IS NULL ORDER BY cm.id ASC LIMIT 200`)
      .all() as unknown as RawChatRow[];
    return rows.map(mapChatRow);
  }
  const rows = db
    .prepare(
      `${selectSql}
       WHERE (cm.sender_id = ? AND cm.receiver_id = ?)
          OR (cm.sender_id = ? AND cm.receiver_id = ?)
       ORDER BY cm.id ASC LIMIT 200`
    )
    .all(userId, peerId, peerId, userId) as unknown as RawChatRow[];
  return rows.map(mapChatRow);
}

export function buildDashboardData(): DashboardData {
  const now = new Date();
  const todayPrefix = now.toISOString().slice(0, 10); // YYYY-MM-DD
  const monthPrefix = now.toISOString().slice(0, 7); // YYYY-MM

  const allItems = db
    .prepare(
      `SELECT ii.invoice_id, ii.quantity, ii.returned_quantity, ii.unit_sell_price,
              ii.unit_wholesale_price_snapshot, ii.currency_name, ii.currency_symbol,
              inv.created_at
       FROM invoice_items ii
       JOIN invoices inv ON inv.id = ii.invoice_id`
    )
    .all() as Array<{
    invoice_id: number;
    quantity: number;
    returned_quantity: number;
    unit_sell_price: number;
    unit_wholesale_price_snapshot: number;
    currency_name: string;
    currency_symbol: string;
    created_at: string;
  }>;

  const damages = db
    .prepare('SELECT quantity, unit_wholesale_price_snapshot, created_at FROM damage_logs')
    .all() as Array<{
    quantity: number;
    unit_wholesale_price_snapshot: number;
    created_at: string;
  }>;

  let todayDamageCost = 0;
  let monthDamageCost = 0;
  let totalDamageCost = 0;
  let todayDamagedPieces = 0;

  for (const d of damages) {
    const cost = d.quantity * d.unit_wholesale_price_snapshot;
    totalDamageCost += cost;
    if (d.created_at.startsWith(monthPrefix)) {
      monthDamageCost += cost;
    }
    if (d.created_at.startsWith(todayPrefix)) {
      todayDamageCost += cost;
      todayDamagedPieces += d.quantity;
    }
  }

  const supplierOrderRows = db
    .prepare('SELECT paid_egp, order_date, received_at FROM supplier_orders')
    .all() as Array<{
    paid_egp: number;
    order_date: string;
    received_at: string | null;
  }>;

  let todaySupplierPaidEgp = 0;
  let monthSupplierPaidEgp = 0;
  let totalSupplierPaidEgp = 0;

  for (const so of supplierOrderRows) {
    const paid = Number(so.paid_egp || 0);
    totalSupplierPaidEgp += paid;
    const orderMonth = so.order_date?.slice(0, 7) ?? '';
    const recvDay = so.received_at?.slice(0, 10) ?? '';
    const recvMonth = so.received_at?.slice(0, 7) ?? '';
    if (orderMonth === monthPrefix || recvMonth === monthPrefix) {
      monthSupplierPaidEgp += paid;
    }
    if (so.order_date === todayPrefix || recvDay === todayPrefix) {
      todaySupplierPaidEgp += paid;
    }
  }

  interface Acc {
    currency_name: string;
    currency_symbol: string;
    today_sales: number;
    today_profit_before_damage: number;
    today_invoice_ids: Set<number>;
    today_items_sold: number;
    month_sales: number;
    month_profit_before_damage: number;
    total_sales: number;
    total_profit_before_damage: number;
  }

  const currencyMap = new Map<string, Acc>();
  const ensureCurrency = (name: string, symbol: string): Acc => {
    const existing = currencyMap.get(name);
    if (existing) return existing;
    const created: Acc = {
      currency_name: name,
      currency_symbol: symbol,
      today_sales: 0,
      today_profit_before_damage: 0,
      today_invoice_ids: new Set(),
      today_items_sold: 0,
      month_sales: 0,
      month_profit_before_damage: 0,
      total_sales: 0,
      total_profit_before_damage: 0,
    };
    currencyMap.set(name, created);
    return created;
  };

  // Always present the 3 core independent currencies in order
  ensureCurrency('جنيه مصري', 'ج.م');
  ensureCurrency('دولار', '$');
  ensureCurrency('يورو', '€');

  const hourlyBuckets = new Map<string, { hour: string; currency_name: string; currency_symbol: string; sales: number; invoiceIds: Set<number> }>();
  const weeklyBuckets = new Map<string, { label: string; currency_name: string; currency_symbol: string; sales: number; invoiceIds: Set<number> }>();
  const monthlyBuckets = new Map<string, { label: string; currency_name: string; currency_symbol: string; sales: number; invoiceIds: Set<number> }>();

  const sevenDaysAgo = new Date(now);
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
  const weekStartPrefix = sevenDaysAgo.toISOString().slice(0, 10);

  for (const item of allItems) {
    const activeQty = Math.max(0, item.quantity - item.returned_quantity);
    const sales = activeQty * item.unit_sell_price;
    const isEgp = item.currency_name === 'جنيه مصري';
    // Per user clarifying rule: wholesale is ALWAYS in EGP without conversion
    const profit = isEgp ? sales - activeQty * item.unit_wholesale_price_snapshot : sales;

    const acc = ensureCurrency(item.currency_name, item.currency_symbol);
    acc.total_sales += sales;
    acc.total_profit_before_damage += profit;

    const datePart = item.created_at.slice(0, 10);

    if (item.created_at.startsWith(monthPrefix)) {
      acc.month_sales += sales;
      acc.month_profit_before_damage += profit;

      const dayLabel = item.created_at.slice(5, 10); // MM-DD
      const mKey = `${dayLabel}__${item.currency_name}`;
      const mBucket = monthlyBuckets.get(mKey) ?? {
        label: dayLabel,
        currency_name: item.currency_name,
        currency_symbol: item.currency_symbol,
        sales: 0,
        invoiceIds: new Set<number>(),
      };
      mBucket.sales += sales;
      if (activeQty > 0) mBucket.invoiceIds.add(item.invoice_id);
      monthlyBuckets.set(mKey, mBucket);
    }

    if (datePart >= weekStartPrefix && datePart <= todayPrefix) {
      const dayLabel = item.created_at.slice(5, 10); // MM-DD
      const wKey = `${dayLabel}__${item.currency_name}`;
      const wBucket = weeklyBuckets.get(wKey) ?? {
        label: dayLabel,
        currency_name: item.currency_name,
        currency_symbol: item.currency_symbol,
        sales: 0,
        invoiceIds: new Set<number>(),
      };
      wBucket.sales += sales;
      if (activeQty > 0) wBucket.invoiceIds.add(item.invoice_id);
      weeklyBuckets.set(wKey, wBucket);
    }

    if (item.created_at.startsWith(todayPrefix)) {
      acc.today_sales += sales;
      acc.today_profit_before_damage += profit;
      acc.today_items_sold += activeQty;
      if (activeQty > 0) {
        acc.today_invoice_ids.add(item.invoice_id);
      }
      const hourStr = item.created_at.slice(11, 13) + ':00';
      const bucketKey = `${hourStr}__${item.currency_name}`;
      const bucket = hourlyBuckets.get(bucketKey) ?? {
        hour: hourStr,
        currency_name: item.currency_name,
        currency_symbol: item.currency_symbol,
        sales: 0,
        invoiceIds: new Set<number>(),
      };
      bucket.sales += sales;
      if (activeQty > 0) bucket.invoiceIds.add(item.invoice_id);
      hourlyBuckets.set(bucketKey, bucket);
    }
  }

  const currencies: CurrencySummaryAdmin[] = Array.from(currencyMap.values()).map((c) => {
    const isEgp = c.currency_name === 'جنيه مصري';
    return {
      currency_name: c.currency_name,
      currency_symbol: c.currency_symbol,
      today_sales: Number(c.today_sales.toFixed(2)),
      today_profit: Number((c.today_profit_before_damage - (isEgp ? todayDamageCost + todaySupplierPaidEgp : 0)).toFixed(2)),
      today_invoices_count: c.today_invoice_ids.size,
      today_items_sold: c.today_items_sold,
      month_sales: Number(c.month_sales.toFixed(2)),
      month_profit: Number((c.month_profit_before_damage - (isEgp ? monthDamageCost + monthSupplierPaidEgp : 0)).toFixed(2)),
      total_sales: Number(c.total_sales.toFixed(2)),
      total_profit: Number((c.total_profit_before_damage - (isEgp ? totalDamageCost + totalSupplierPaidEgp : 0)).toFixed(2)),
    };
  });

  const lowStockProducts = db
    .prepare(
      "SELECT id, name, sku, COALESCE(NULLIF(TRIM(category), ''), 'عام') AS category, stock_quantity, low_stock_alert, wholesale_price, min_selling_price, created_at, updated_at FROM products WHERE stock_quantity <= low_stock_alert ORDER BY stock_quantity ASC"
    )
    .all() as unknown as ProductAdmin[];

  const topSellingProducts = db
    .prepare(
      `SELECT p.id AS product_id, p.name, p.sku, p.stock_quantity, p.low_stock_alert,
              COALESCE(SUM(ii.quantity - ii.returned_quantity), 0) AS sold_quantity
       FROM products p
       LEFT JOIN invoice_items ii ON ii.product_id = p.id
       GROUP BY p.id
       ORDER BY sold_quantity DESC, p.stock_quantity DESC
       LIMIT 6`
    )
    .all() as unknown as TopSellingProduct[];

  const pendingReturnsRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM return_requests WHERE status = 'PENDING'")
    .get() as { cnt: number };

  const hourlyChart = Array.from(hourlyBuckets.values())
    .map((b) => ({
      hour: b.hour,
      currency_name: b.currency_name,
      currency_symbol: b.currency_symbol,
      sales: Number(b.sales.toFixed(2)),
      orders: b.invoiceIds.size,
    }))
    .sort((a, b) => a.hour.localeCompare(b.hour));

  const weeklyChart: DashboardChartPoint[] = Array.from(weeklyBuckets.values())
    .map((b) => ({
      label: b.label,
      currency_name: b.currency_name,
      currency_symbol: b.currency_symbol,
      sales: Number(b.sales.toFixed(2)),
      orders: b.invoiceIds.size,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const monthlyChart: DashboardChartPoint[] = Array.from(monthlyBuckets.values())
    .map((b) => ({
      label: b.label,
      currency_name: b.currency_name,
      currency_symbol: b.currency_symbol,
      sales: Number(b.sales.toFixed(2)),
      orders: b.invoiceIds.size,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const latestInvoices = listInvoices('SUPER_ADMIN', 0).slice(-12).reverse();

  return {
    currencies,
    today_damage_cost_egp: Number(todayDamageCost.toFixed(2)),
    month_damage_cost_egp: Number(monthDamageCost.toFixed(2)),
    total_damage_cost_egp: Number(totalDamageCost.toFixed(2)),
    today_supplier_paid_egp: Number(todaySupplierPaidEgp.toFixed(2)),
    month_supplier_paid_egp: Number(monthSupplierPaidEgp.toFixed(2)),
    total_supplier_paid_egp: Number(totalSupplierPaidEgp.toFixed(2)),
    today_damaged_pieces: todayDamagedPieces,
    low_stock_products: lowStockProducts,
    top_selling_products: topSellingProducts,
    pending_returns_count: pendingReturnsRow?.cnt ?? 0,
    hourly_chart: hourlyChart,
    weekly_chart: weeklyChart,
    monthly_chart: monthlyChart,
    latest_invoices: latestInvoices,
  };
}

export function buildStocktakingData(): StocktakingRow[] {
  const products = db
    .prepare(
      "SELECT id, name, sku, barcode, COALESCE(NULLIF(TRIM(category), ''), 'عام') AS category, stock_quantity, wholesale_price, min_selling_price FROM products ORDER BY id DESC"
    )
    .all() as Array<{
    id: number;
    name: string;
    sku: string | null;
    barcode: string | null;
    category: string;
    stock_quantity: number;
    wholesale_price: number;
    min_selling_price: number;
  }>;

  const salesRows = db
    .prepare(
      `SELECT product_id, COALESCE(SUM(quantity - returned_quantity), 0) AS sold_qty,
              COALESCE(SUM(returned_quantity), 0) AS ret_qty
       FROM invoice_items
       WHERE product_id IS NOT NULL
       GROUP BY product_id`
    )
    .all() as Array<{ product_id: number; sold_qty: number; ret_qty: number }>;

  const reasonRows = db
    .prepare(
      `SELECT ii.product_id, rr.return_reason
       FROM return_requests rr
       JOIN invoice_items ii ON ii.id = rr.invoice_item_id
       WHERE ii.product_id IS NOT NULL AND rr.status = 'COMPLETED'`
    )
    .all() as Array<{ product_id: number; return_reason: string }>;

  const damageRows = db
    .prepare(
      `SELECT product_id, COALESCE(SUM(quantity), 0) AS dmg_qty,
              COALESCE(SUM(quantity * unit_wholesale_price_snapshot), 0) AS dmg_cost
       FROM damage_logs
       WHERE product_id IS NOT NULL
       GROUP BY product_id`
    )
    .all() as Array<{ product_id: number; dmg_qty: number; dmg_cost: number }>;

  const countRows = db
    .prepare('SELECT product_id, actual_count, updated_at FROM stocktaking_counts')
    .all() as Array<{ product_id: number; actual_count: number; updated_at: string }>;

  const salesMap = new Map(salesRows.map((r) => [r.product_id, r]));
  const damageMap = new Map(damageRows.map((r) => [r.product_id, r]));
  const countMap = new Map(countRows.map((r) => [r.product_id, r]));
  const reasonsMap = new Map<number, string[]>();
  for (const r of reasonRows) {
    const arr = reasonsMap.get(r.product_id) ?? [];
    arr.push(r.return_reason);
    reasonsMap.set(r.product_id, arr);
  }

  return products.map((p) => {
    const s = salesMap.get(p.id);
    const d = damageMap.get(p.id);
    const c = countMap.get(p.id);
    const actual = c ? c.actual_count : null;
    return {
      product_id: p.id,
      name: p.name,
      sku: p.sku,
      barcode: p.barcode ?? null,
      category: p.category,
      book_stock: p.stock_quantity,
      sold_quantity: s?.sold_qty ?? 0,
      returned_quantity: s?.ret_qty ?? 0,
      return_reasons: reasonsMap.get(p.id) ?? [],
      damaged_quantity: d?.dmg_qty ?? 0,
      damaged_wholesale_cost_egp: Number((d?.dmg_cost ?? 0).toFixed(2)),
      wholesale_price: p.wholesale_price,
      min_selling_price: p.min_selling_price,
      actual_count: actual,
      variance: actual !== null ? actual - p.stock_quantity : null,
      updated_at: c?.updated_at ?? null,
    };
  });
}

export interface ReportQueryFilter {
  period?: ReportPeriodMode;
  date?: string;
  fromDate?: string;
  toDate?: string;
  month?: string;
  year?: string;
  sellerId?: number;
}

function normalizeDateRange(fromRaw?: string, toRaw?: string, fallback?: string): { start: string; end: string } {
  const f = fromRaw && /^\d{4}-\d{2}-\d{2}$/.test(fromRaw) ? fromRaw : fallback ?? new Date().toISOString().slice(0, 10);
  const t = toRaw && /^\d{4}-\d{2}-\d{2}$/.test(toRaw) ? toRaw : f;
  return f <= t ? { start: f, end: t } : { start: t, end: f };
}

function querySupplierPurchasesForPeriod(
  period: ReportPeriodMode,
  targetDate: string,
  range: { start: string; end: string },
  targetMonth: string,
  targetYear: string
): {
  orders: SupplierOrderItem[];
  totals: {
    orders_count: number;
    received_count: number;
    ordered_count: number;
    total_pieces: number;
    total_cost_egp: number;
    total_paid_egp: number;
    total_remaining_egp: number;
  };
} {
  let sql = `
    SELECT
      so.id,
      so.supplier_id,
      s.name AS supplier_name,
      s.phone AS supplier_phone,
      so.product_id,
      p.name AS product_name,
      p.sku AS product_sku,
      so.item_name,
      so.category,
      so.quantity,
      so.unit_cost_egp,
      so.total_cost_egp,
      so.paid_egp,
      so.status,
      so.order_date,
      so.expected_date,
      so.received_at,
      so.notes,
      u.name AS created_by_name,
      so.created_at
    FROM supplier_orders so
    JOIN suppliers s ON s.id = so.supplier_id
    LEFT JOIN products p ON p.id = so.product_id
    LEFT JOIN users u ON u.id = so.created_by
    WHERE 1 = 1
  `;
  const params: Array<string | number> = [];

  if (period === 'today') {
    sql += ' AND (so.order_date = ? OR (so.received_at IS NOT NULL AND substr(so.received_at, 1, 10) = ?))';
    params.push(targetDate, targetDate);
  } else if (period === 'range') {
    sql +=
      ' AND ((so.order_date >= ? AND so.order_date <= ?) OR (so.received_at IS NOT NULL AND substr(so.received_at, 1, 10) >= ? AND substr(so.received_at, 1, 10) <= ?))';
    params.push(range.start, range.end, range.start, range.end);
  } else if (period === 'month') {
    sql +=
      ' AND (substr(so.order_date, 1, 7) = ? OR (so.received_at IS NOT NULL AND substr(so.received_at, 1, 7) = ?))';
    params.push(targetMonth, targetMonth);
  } else if (period === 'year') {
    sql +=
      ' AND (substr(so.order_date, 1, 4) = ? OR (so.received_at IS NOT NULL AND substr(so.received_at, 1, 4) = ?))';
    params.push(targetYear, targetYear);
  }
  sql += ' ORDER BY so.id DESC';

  const rows = db.prepare(sql).all(...params) as Array<{
    id: number;
    supplier_id: number;
    supplier_name: string;
    supplier_phone: string | null;
    product_id: number | null;
    product_name: string | null;
    product_sku: string | null;
    item_name: string;
    category: string;
    quantity: number;
    unit_cost_egp: number;
    total_cost_egp: number;
    paid_egp: number;
    status: 'ORDERED' | 'RECEIVED';
    order_date: string;
    expected_date: string | null;
    received_at: string | null;
    notes: string | null;
    created_by_name: string | null;
    created_at: string;
  }>;

  let receivedCount = 0;
  let orderedCount = 0;
  let totalPieces = 0;
  let totalCost = 0;
  let totalPaid = 0;
  let totalRemaining = 0;

  const orders: SupplierOrderItem[] = rows.map((o) => {
    const unitCost = Number(Number(o.unit_cost_egp || 0).toFixed(2));
    const cost = Number(Number(o.total_cost_egp || 0).toFixed(2));
    const paid = Number(Number(o.paid_egp || 0).toFixed(2));
    const remaining = Number(Math.max(0, cost - paid).toFixed(2));

    if (o.status === 'RECEIVED') receivedCount += 1;
    else orderedCount += 1;
    totalPieces += Number(o.quantity || 0);
    totalCost += cost;
    totalPaid += paid;
    totalRemaining += remaining;

    return {
      ...o,
      unit_cost_egp: unitCost,
      total_cost_egp: cost,
      paid_egp: paid,
      remaining_egp: remaining,
    };
  });

  return {
    orders,
    totals: {
      orders_count: orders.length,
      received_count: receivedCount,
      ordered_count: orderedCount,
      total_pieces: totalPieces,
      total_cost_egp: Number(totalCost.toFixed(2)),
      total_paid_egp: Number(totalPaid.toFixed(2)),
      total_remaining_egp: Number(totalRemaining.toFixed(2)),
    },
  };
}

export function buildDailyCommissionReport(
  dateOrOptions: string | ReportQueryFilter,
  legacySellerIdFilter?: number
): DailyCommissionReport {
  const now = new Date();
  const todayPrefix = now.toISOString().slice(0, 10);
  const monthPrefix = now.toISOString().slice(0, 7);
  const yearPrefix = now.toISOString().slice(0, 4);

  const opts: ReportQueryFilter =
    typeof dateOrOptions === 'string'
      ? { period: 'today', date: dateOrOptions, sellerId: legacySellerIdFilter }
      : dateOrOptions;

  const period: ReportPeriodMode = opts.period ?? 'today';
  const targetDate = opts.date && /^\d{4}-\d{2}-\d{2}$/.test(opts.date) ? opts.date : todayPrefix;
  const targetMonth = opts.month && /^\d{4}-\d{2}$/.test(opts.month) ? opts.month : monthPrefix;
  const targetYear = opts.year && /^\d{4}$/.test(opts.year) ? opts.year : yearPrefix;
  const range = normalizeDateRange(opts.fromDate, opts.toDate, targetDate);
  const sellerIdFilter = opts.sellerId ?? legacySellerIdFilter;

  let periodLabel = `يوم ${targetDate}`;
  if (period === 'range') {
    periodLabel = `من ${range.start} إلى ${range.end}`;
  } else if (period === 'month') {
    periodLabel = `شهر ${targetMonth}`;
  } else if (period === 'year') {
    periodLabel = `سنة ${targetYear}`;
  } else if (period === 'total') {
    periodLabel = 'كامل الفترات';
  }

  const users = db
    .prepare('SELECT id, name, role, commission_rate, fixed_salary FROM users')
    .all() as Array<{ id: number; name: string; role: UserRole; commission_rate: number; fixed_salary: number }>;
  const userMap = new Map(users.map((u) => [u.id, u]));

  let sql = `
    SELECT id, invoice_number, seller_id, seller_name_snapshot AS seller_name,
           currency_name, currency_symbol, created_at
    FROM invoices
    WHERE 1 = 1
  `;
  const params: Array<string | number> = [];

  if (period === 'today') {
    sql += ' AND substr(created_at, 1, 10) = ?';
    params.push(targetDate);
  } else if (period === 'range') {
    sql += ' AND substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?';
    params.push(range.start, range.end);
  } else if (period === 'month') {
    sql += ' AND substr(created_at, 1, 7) = ?';
    params.push(targetMonth);
  } else if (period === 'year') {
    sql += ' AND substr(created_at, 1, 4) = ?';
    params.push(targetYear);
  }

  if (sellerIdFilter) {
    sql += ' AND seller_id = ?';
    params.push(sellerIdFilter);
  }
  sql += ' ORDER BY invoice_number ASC';

  const invRows = db.prepare(sql).all(...params) as Array<{
    id: number;
    invoice_number: number;
    seller_id: number;
    seller_name: string;
    currency_name: string;
    currency_symbol: string;
    created_at: string;
  }>;

  let dmgSql = `
    SELECT dl.id, dl.product_id, dl.product_name_snapshot, dl.reported_by,
           COALESCE(u.name, 'حساب محذوف') AS reporter_name, dl.quantity, dl.unit_wholesale_price_snapshot,
           ROUND(dl.quantity * dl.unit_wholesale_price_snapshot, 2) AS total_wholesale_cost,
           dl.currency_name, dl.reason, dl.created_at
    FROM damage_logs dl
    LEFT JOIN users u ON u.id = dl.reported_by
    WHERE 1 = 1
  `;
  const dmgParams: Array<string | number> = [];
  if (period === 'today') {
    dmgSql += ' AND substr(dl.created_at, 1, 10) = ?';
    dmgParams.push(targetDate);
  } else if (period === 'range') {
    dmgSql += ' AND substr(dl.created_at, 1, 10) >= ? AND substr(dl.created_at, 1, 10) <= ?';
    dmgParams.push(range.start, range.end);
  } else if (period === 'month') {
    dmgSql += ' AND substr(dl.created_at, 1, 7) = ?';
    dmgParams.push(targetMonth);
  } else if (period === 'year') {
    dmgSql += ' AND substr(dl.created_at, 1, 4) = ?';
    dmgParams.push(targetYear);
  }

  if (sellerIdFilter) {
    dmgSql += ' AND dl.reported_by = ?';
    dmgParams.push(sellerIdFilter);
  }
  dmgSql += ' ORDER BY dl.id DESC';
  const damageLogs = db.prepare(dmgSql).all(...dmgParams) as unknown as DamageLogAdmin[];
  const totalDamageCostEgp = Number(
    damageLogs.reduce((acc, d) => acc + d.total_wholesale_cost, 0).toFixed(2)
  );
  const totalDamagedPieces = damageLogs.reduce((acc, d) => acc + d.quantity, 0);

  const supplierPurchasesData = !sellerIdFilter
    ? querySupplierPurchasesForPeriod(period, targetDate, range, targetMonth, targetYear)
    : {
        orders: [],
        totals: {
          orders_count: 0,
          received_count: 0,
          ordered_count: 0,
          total_pieces: 0,
          total_cost_egp: 0,
          total_paid_egp: 0,
          total_remaining_egp: 0,
        },
      };

  if (invRows.length === 0) {
    return {
      date: period === 'today' ? targetDate : periodLabel,
      period,
      period_label: periodLabel,
      from_date: period === 'range' ? range.start : null,
      to_date: period === 'range' ? range.end : null,
      sellers: [],
      invoices: [],
      damage_logs: damageLogs,
      total_damage_cost_egp: totalDamageCostEgp,
      total_damaged_pieces: totalDamagedPieces,
      supplier_purchases: supplierPurchasesData.orders,
      supplier_purchases_totals: supplierPurchasesData.totals,
    };
  }

  const ids = invRows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const items = db
    .prepare(
      `SELECT id, invoice_id, product_id, product_name_snapshot, quantity, unit_sell_price,
              unit_wholesale_price_snapshot, currency_name, currency_symbol, returned_quantity
       FROM invoice_items WHERE invoice_id IN (${placeholders}) ORDER BY id ASC`
    )
    .all(...ids) as unknown as InvoiceItemAdmin[];

  const reasons = db
    .prepare(
      `SELECT invoice_id, return_reason FROM return_requests WHERE invoice_id IN (${placeholders}) AND status IN ('PENDING', 'APPROVED', 'COMPLETED')`
    )
    .all(...ids) as Array<{ invoice_id: number; return_reason: string }>;

  const itemsByInv = new Map<number, InvoiceItemAdmin[]>();
  for (const item of items) {
    const arr = itemsByInv.get(item.invoice_id) ?? [];
    arr.push(item);
    itemsByInv.set(item.invoice_id, arr);
  }
  const reasonsByInv = new Map<number, string[]>();
  for (const r of reasons) {
    const arr = reasonsByInv.get(r.invoice_id) ?? [];
    arr.push(r.return_reason);
    reasonsByInv.set(r.invoice_id, arr);
  }

  const sellerAccMap = new Map<
    string,
    {
      seller_id: number;
      seller_name: string;
      commission_rate: number;
      fixed_salary: number;
      invoiceIds: Set<number>;
      items_sold: number;
      currencies: Map<string, { currency_name: string; currency_symbol: string; net_sales: number }>;
    }
  >();

  const invoices: Invoice[] = invRows.map((inv) => {
    const invItems = itemsByInv.get(inv.id) ?? [];
    let grossTotal = 0;
    let netTotal = 0;
    let activeCount = 0;
    let totalReturned = 0;

    const u = inv.seller_id ? userMap.get(inv.seller_id) : undefined;
    const rate = u ? Number(u.commission_rate ?? 0) : 0;
    const fixedSal = u ? Number(u.fixed_salary ?? 0) : 0;
    const accKey = inv.seller_id ? `id:${inv.seller_id}` : `name:${inv.seller_name}`;
    const sAcc = sellerAccMap.get(accKey) ?? {
      seller_id: inv.seller_id ?? 0,
      seller_name: inv.seller_name,
      commission_rate: rate,
      fixed_salary: fixedSal,
      invoiceIds: new Set<number>(),
      items_sold: 0,
      currencies: new Map(),
    };
    sAcc.invoiceIds.add(inv.id);

    for (const item of invItems) {
      grossTotal += item.unit_sell_price * item.quantity;
      const activeQty = Math.max(0, item.quantity - item.returned_quantity);
      const itemNet = item.unit_sell_price * activeQty;
      netTotal += itemNet;
      activeCount += activeQty;
      totalReturned += item.returned_quantity;
      sAcc.items_sold += activeQty;

      const cAcc = sAcc.currencies.get(item.currency_name) ?? {
        currency_name: item.currency_name,
        currency_symbol: item.currency_symbol,
        net_sales: 0,
      };
      cAcc.net_sales += itemNet;
      sAcc.currencies.set(item.currency_name, cAcc);
    }

    sellerAccMap.set(accKey, sAcc);
    const statusLabel: InvoiceStatusLabel =
      totalReturned === 0 ? 'مكتملة' : activeCount === 0 ? 'مسترجعة بالكامل' : 'مرتجع جزئي';

    return {
      ...inv,
      items: invItems,
      gross_total: Number(grossTotal.toFixed(2)),
      net_total: Number(netTotal.toFixed(2)),
      active_items_count: activeCount,
      status_label: statusLabel,
      return_reasons: reasonsByInv.get(inv.id) ?? [],
    };
  });

  const sellers: DailyCommissionSellerRow[] = Array.from(sellerAccMap.values()).map((s) => ({
    seller_id: s.seller_id,
    seller_name: s.seller_name,
    commission_rate: s.commission_rate,
    fixed_salary: s.fixed_salary,
    invoices_count: s.invoiceIds.size,
    items_sold: s.items_sold,
    currency_totals: Array.from(s.currencies.values()).map((c) => ({
      currency_name: c.currency_name,
      currency_symbol: c.currency_symbol,
      net_sales: Number(c.net_sales.toFixed(2)),
      commission_amount: Number(((c.net_sales * s.commission_rate) / 100).toFixed(2)),
    })),
  }));

  return {
    date: period === 'today' ? targetDate : periodLabel,
    period,
    period_label: periodLabel,
    from_date: period === 'range' ? range.start : null,
    to_date: period === 'range' ? range.end : null,
    sellers,
    invoices,
    damage_logs: damageLogs,
    total_damage_cost_egp: totalDamageCostEgp,
    total_damaged_pieces: totalDamagedPieces,
    supplier_purchases: supplierPurchasesData.orders,
    supplier_purchases_totals: supplierPurchasesData.totals,
  };
}

export function getUnreadChatSummary(userId: number): ChatUnreadSummary {
  const readRows = db
    .prepare('SELECT thread_key, last_read_id FROM chat_reads WHERE user_id = ?')
    .all(userId) as Array<{ thread_key: string; last_read_id: number }>;

  const readMap = new Map<string, number>();
  for (const r of readRows) {
    readMap.set(r.thread_key, Number(r.last_read_id ?? 0));
  }

  const groupLastReadId = readMap.get('group') ?? 0;
  const groupRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM chat_messages
       WHERE receiver_id IS NULL AND sender_id != ? AND id > ?`
    )
    .get(userId, groupLastReadId) as { cnt: number };
  const groupUnread = Number(groupRow?.cnt ?? 0);

  const dmRows = db
    .prepare(
      `SELECT sender_id, COUNT(*) AS cnt
       FROM chat_messages
       WHERE receiver_id = ? AND is_read = 0
       GROUP BY sender_id`
    )
    .all(userId) as Array<{ sender_id: number; cnt: number }>;

  const byPeer: Record<number, number> = {};
  let directUnread = 0;
  for (const row of dmRows) {
    const cnt = Number(row.cnt ?? 0);
    if (cnt > 0) {
      byPeer[row.sender_id] = cnt;
      directUnread += cnt;
    }
  }

  return {
    total_unread: groupUnread + directUnread,
    group_unread: groupUnread,
    by_peer: byPeer,
  };
}

export function getUnseenDamageCount(userId: number, role: UserRole): number {
  if (role !== 'SUPER_ADMIN' && role !== 'ADMIN') return 0;
  const row = db
    .prepare('SELECT last_seen_damage_id FROM damage_reads WHERE user_id = ?')
    .get(userId) as { last_seen_damage_id: number } | undefined;
  const lastSeenId = Number(row?.last_seen_damage_id ?? 0);

  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM damage_logs
       WHERE id > ? AND COALESCE(reported_by, 0) != ?`
    )
    .get(lastSeenId, userId) as { cnt: number };

  return Number(countRow?.cnt ?? 0);
}

export function insertActivityNotification(params: {
  kind: LiveNotification['kind'];
  title: string;
  message: string;
  actorId: number | null;
  targetRole: 'ALL' | 'ADMIN' | 'USER';
  targetUserId?: number | null;
  peerId?: number | 'group';
  refId?: number;
  createdAt?: string;
}): LiveNotification {
  const createdAt = params.createdAt ?? new Date().toISOString();
  const peerStr = params.peerId !== undefined ? String(params.peerId) : null;
  const info = db
    .prepare(
      `INSERT INTO activity_notifications (kind, title, message, actor_id, target_role, target_user_id, peer_id, ref_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.kind,
      params.title,
      params.message,
      params.actorId,
      params.targetRole,
      params.targetUserId ?? null,
      peerStr,
      params.refId ?? null,
      createdAt
    );

  const dbId = Number(info.lastInsertRowid);
  const notification: LiveNotification = {
    id: `act-${dbId}`,
    kind: params.kind,
    title: params.title,
    message: params.message,
    created_at: createdAt,
  };
  if (params.peerId !== undefined) notification.peer_id = params.peerId;
  if (params.refId !== undefined) notification.ref_id = params.refId;
  return notification;
}

export function clearActivityAlertsForUser(userId: number): number {
  const maxRow = db
    .prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM activity_notifications')
    .get() as { max_id: number };
  const maxId = Number(maxRow?.max_id ?? 0);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO user_notification_cursors (user_id, last_cleared_id, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET last_cleared_id = MAX(user_notification_cursors.last_cleared_id, excluded.last_cleared_id), updated_at = excluded.updated_at`
  ).run(userId, maxId, now);
  return maxId;
}

export function buildActiveAlertsForUser(
  role: UserRole,
  userId: number,
  perms: SellerPermissions
): LiveNotification[] {
  const alerts: LiveNotification[] = [];
  const isAdmin = role === 'SUPER_ADMIN' || role === 'ADMIN';
  const coveredKindRef = new Set<string>();

  const cursorRow = db
    .prepare('SELECT last_cleared_id FROM user_notification_cursors WHERE user_id = ?')
    .get(userId) as { last_cleared_id: number } | undefined;
  const lastClearedId = Number(cursorRow?.last_cleared_id ?? 0);
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const activityRows = db
    .prepare(
      `SELECT id, kind, title, message, actor_id, target_role, target_user_id, peer_id, ref_id, created_at
       FROM activity_notifications
       WHERE id > ?
         AND created_at >= ?
         AND COALESCE(actor_id, 0) != ?
       ORDER BY id DESC
       LIMIT 45`
    )
    .all(lastClearedId, sevenDaysAgo, userId) as Array<{
    id: number;
    kind: LiveNotification['kind'];
    title: string;
    message: string;
    actor_id: number | null;
    target_role: 'ALL' | 'ADMIN' | 'USER';
    target_user_id: number | null;
    peer_id: string | null;
    ref_id: number | null;
    created_at: string;
  }>;

  for (const row of activityRows) {
    if (row.target_role === 'ADMIN' && !isAdmin) continue;
    if (row.target_role === 'USER' && row.target_user_id !== userId) continue;
    if (!isAdmin && row.kind === 'NOTE' && !perms.can_use_notes_chat) continue;
    if (!isAdmin && row.kind === 'LOW_STOCK') continue;

    const notif: LiveNotification = {
      id: `act-${row.id}`,
      kind: row.kind,
      title: row.title,
      message: row.message,
      created_at: row.created_at,
    };
    if (row.peer_id === 'group') {
      notif.peer_id = 'group';
    } else if (row.peer_id !== null && !Number.isNaN(Number(row.peer_id))) {
      notif.peer_id = Number(row.peer_id);
    }
    if (row.ref_id !== null) {
      notif.ref_id = row.ref_id;
      coveredKindRef.add(`${row.kind}:${row.ref_id}`);
    }
    alerts.push(notif);
  }

  if (isAdmin) {
    const lowStock = db
      .prepare(
        'SELECT id, name, stock_quantity, low_stock_alert, updated_at FROM products WHERE stock_quantity <= low_stock_alert ORDER BY stock_quantity ASC LIMIT 15'
      )
      .all() as Array<{
      id: number;
      name: string;
      stock_quantity: number;
      low_stock_alert: number;
      updated_at: string;
    }>;
    for (const p of lowStock) {
      alerts.push({
        id: `active-low-${p.id}`,
        kind: 'LOW_STOCK',
        title: 'تنبيه انخفاض المخزون',
        message: `الصنف "${p.name}" رصيده الحالي (${p.stock_quantity}) وصل إلى الحد الأدنى (${p.low_stock_alert})`,
        created_at: p.updated_at,
        ref_id: p.id,
      });
    }

    const pendingReturns = db
      .prepare(
        `SELECT rr.id, inv.invoice_number, ii.product_name_snapshot, rr.return_quantity, rr.return_reason, rr.created_at
         FROM return_requests rr
         JOIN invoices inv ON inv.id = rr.invoice_id
         JOIN invoice_items ii ON ii.id = rr.invoice_item_id
         WHERE rr.status = 'PENDING'
         ORDER BY rr.id DESC LIMIT 15`
      )
      .all() as Array<{
      id: number;
      invoice_number: number;
      product_name_snapshot: string;
      return_quantity: number;
      return_reason: string;
      created_at: string;
    }>;
    for (const rr of pendingReturns) {
      if (coveredKindRef.has(`RETURN_REQUEST:${rr.id}`)) continue;
      alerts.push({
        id: `active-ret-${rr.id}`,
        kind: 'RETURN_REQUEST',
        title: 'طلب استرجاع بانتظار الموافقة',
        message: `فاتورة #${rr.invoice_number} — ${rr.product_name_snapshot} (${rr.return_quantity} قطعة) — السبب: ${rr.return_reason}`,
        created_at: rr.created_at,
        ref_id: rr.id,
      });
    }

    const damageReadRow = db
      .prepare('SELECT last_seen_damage_id FROM damage_reads WHERE user_id = ?')
      .get(userId) as { last_seen_damage_id: number } | undefined;
    const lastSeenDamageId = Number(damageReadRow?.last_seen_damage_id ?? 0);

    const unseenDamages = db
      .prepare(
        `SELECT dl.id, dl.product_name_snapshot, dl.quantity, dl.reason, dl.created_at,
                COALESCE(u.name, 'حساب محذوف') AS reporter_name
         FROM damage_logs dl
         LEFT JOIN users u ON u.id = dl.reported_by
         WHERE dl.id > ? AND COALESCE(dl.reported_by, 0) != ?
         ORDER BY dl.id DESC LIMIT 15`
      )
      .all(lastSeenDamageId, userId) as Array<{
      id: number;
      product_name_snapshot: string;
      quantity: number;
      reason: string;
      created_at: string;
      reporter_name: string;
    }>;
    for (const d of unseenDamages) {
      if (coveredKindRef.has(`DAMAGE:${d.id}`)) continue;
      alerts.push({
        id: `active-dmg-${d.id}`,
        kind: 'DAMAGE',
        title: 'تم تسجيل قطعة تالفة / هالكة',
        message: `سجّل ${d.reporter_name} هالك (${d.quantity} قطعة) من "${d.product_name_snapshot}" — السبب: ${d.reason}`,
        created_at: d.created_at,
        ref_id: d.id,
      });
    }

    const unreadTeamNotes = db
      .prepare(
        `SELECT n.id, COALESCE(u.name, 'عضو فريق') AS author_name, n.content, n.created_at
         FROM notes n
         LEFT JOIN users u ON u.id = n.author_id
         LEFT JOIN note_reads nr ON nr.note_id = n.id AND nr.user_id = ?
         WHERE n.author_id != ? AND nr.note_id IS NULL AND (n.target_user_id IS NULL OR n.target_user_id = ?)
         ORDER BY n.id DESC LIMIT 15`
      )
      .all(userId, userId, userId) as Array<{ id: number; author_name: string; content: string; created_at: string }>;
    for (const n of unreadTeamNotes) {
      if (coveredKindRef.has(`NOTE:${n.id}`)) continue;
      alerts.push({
        id: `active-note-${n.id}`,
        kind: 'NOTE',
        title: `ملاحظة تشغيلية من ${n.author_name}`,
        message: n.content,
        created_at: n.created_at,
        ref_id: n.id,
      });
    }
  } else {
    if (perms.can_request_return) {
      const approvedReturns = db
        .prepare(
          `SELECT rr.id, inv.invoice_number, ii.product_name_snapshot, rr.return_quantity, rr.approved_at, rr.created_at
           FROM return_requests rr
           JOIN invoices inv ON inv.id = rr.invoice_id
           JOIN invoice_items ii ON ii.id = rr.invoice_item_id
           WHERE rr.status = 'APPROVED' AND (rr.requested_by = ? OR inv.seller_id = ?)
           ORDER BY rr.id DESC LIMIT 15`
        )
        .all(userId, userId) as Array<{
        id: number;
        invoice_number: number;
        product_name_snapshot: string;
        return_quantity: number;
        approved_at: string | null;
        created_at: string;
      }>;
      for (const rr of approvedReturns) {
        if (coveredKindRef.has(`RETURN_APPROVED:${rr.id}`)) continue;
        alerts.push({
          id: `active-ret-app-${rr.id}`,
          kind: 'RETURN_APPROVED',
          title: 'طلب استرجاع معتمد بانتظار تأكيد الاستلام',
          message: `فاتورة #${rr.invoice_number} — ${rr.product_name_snapshot} (${rr.return_quantity} قطعة)`,
          created_at: rr.approved_at ?? rr.created_at,
          ref_id: rr.id,
        });
      }
    }

    if (perms.can_use_notes_chat) {
      const unreadAdminNotes = db
        .prepare(
          `SELECT n.id, COALESCE(u.name, 'الإدارة') AS author_name, n.content, n.created_at
           FROM notes n
           LEFT JOIN users u ON u.id = n.author_id
           LEFT JOIN note_reads nr ON nr.note_id = n.id AND nr.user_id = ?
           WHERE u.role IN ('SUPER_ADMIN', 'ADMIN')
             AND (n.target_user_id IS NULL OR n.target_user_id = ?)
             AND nr.note_id IS NULL
           ORDER BY n.id DESC LIMIT 15`
        )
        .all(userId, userId) as Array<{ id: number; author_name: string; content: string; created_at: string }>;
      for (const n of unreadAdminNotes) {
        if (coveredKindRef.has(`NOTE:${n.id}`)) continue;
        alerts.push({
          id: `active-note-${n.id}`,
          kind: 'NOTE',
          title: `توجيه من الإدارة (${n.author_name})`,
          message: n.content,
          created_at: n.created_at,
          ref_id: n.id,
        });
      }
    }
  }

  // Unread Live Chat messages (direct & team group) for both Admins and authorized Sellers
  if (isAdmin || perms.can_use_notes_chat) {
    const formatChatAlertPreview = (msg: string, attName: string | null, attType: string | null) => {
      if (msg.trim()) return msg;
      if (attType?.startsWith('image/')) return '📷 صورة مرفقة';
      if (attName) return `📎 ملف: ${attName}`;
      return 'رسالة جديدة';
    };

    const unreadDirectMessages = db
      .prepare(
        `SELECT cm.id, cm.sender_id, u.name AS sender_name, cm.message, cm.attachment_name, cm.attachment_type, cm.created_at
         FROM chat_messages cm
         JOIN users u ON u.id = cm.sender_id
         WHERE cm.receiver_id = ? AND cm.is_read = 0
         ORDER BY cm.id DESC LIMIT 12`
      )
      .all(userId) as Array<{
      id: number;
      sender_id: number;
      sender_name: string;
      message: string;
      attachment_name: string | null;
      attachment_type: string | null;
      created_at: string;
    }>;

    for (const cm of unreadDirectMessages) {
      alerts.push({
        id: `active-chat-${cm.id}`,
        kind: 'CHAT',
        title: `رسالة مباشرة من ${cm.sender_name}`,
        message: formatChatAlertPreview(cm.message, cm.attachment_name, cm.attachment_type),
        created_at: cm.created_at,
        peer_id: cm.sender_id,
        ref_id: cm.id,
      });
    }

    const groupReadRow = db
      .prepare("SELECT last_read_id FROM chat_reads WHERE user_id = ? AND thread_key = 'group'")
      .get(userId) as { last_read_id: number } | undefined;
    const groupLastReadId = Number(groupReadRow?.last_read_id ?? 0);

    const unreadGroupMessages = db
      .prepare(
        `SELECT cm.id, cm.sender_id, u.name AS sender_name, cm.message, cm.attachment_name, cm.attachment_type, cm.created_at
         FROM chat_messages cm
         JOIN users u ON u.id = cm.sender_id
         WHERE cm.receiver_id IS NULL AND cm.sender_id != ? AND cm.id > ?
         ORDER BY cm.id DESC LIMIT 10`
      )
      .all(userId, groupLastReadId) as Array<{
      id: number;
      sender_id: number;
      sender_name: string;
      message: string;
      attachment_name: string | null;
      attachment_type: string | null;
      created_at: string;
    }>;

    for (const cm of unreadGroupMessages) {
      alerts.push({
        id: `active-chat-${cm.id}`,
        kind: 'CHAT',
        title: `رسالة في المجموعة من ${cm.sender_name}`,
        message: formatChatAlertPreview(cm.message, cm.attachment_name, cm.attachment_type),
        created_at: cm.created_at,
        peer_id: 'group',
        ref_id: cm.id,
      });
    }
  }

  alerts.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return alerts.slice(0, 35);
}

export function listExchangeRates(): CurrencyExchangeRate[] {
  return db
    .prepare('SELECT currency_name, rate_to_egp, updated_at FROM currency_exchange_rates ORDER BY currency_name ASC')
    .all() as unknown as CurrencyExchangeRate[];
}

export function listBazaarExpenses(filter?: {
  date?: string;
  fromDate?: string;
  toDate?: string;
  month?: string;
  year?: string;
}): BazaarExpense[] {
  let sql = `
    SELECT id, COALESCE(NULLIF(TRIM(group_title), ''), 'مصروفات عامة') AS group_title,
           title, category, amount_egp, expense_date, notes, created_by, created_at
    FROM bazaar_expenses
    WHERE 1 = 1
  `;
  const params: Array<string> = [];
  if (filter?.date) {
    sql += ' AND expense_date = ?';
    params.push(filter.date);
  } else if (filter?.fromDate && filter?.toDate) {
    sql += ' AND expense_date >= ? AND expense_date <= ?';
    params.push(filter.fromDate, filter.toDate);
  } else if (filter?.month) {
    sql += ' AND substr(expense_date, 1, 7) = ?';
    params.push(filter.month);
  } else if (filter?.year) {
    sql += ' AND substr(expense_date, 1, 4) = ?';
    params.push(filter.year);
  }
  sql += ' ORDER BY expense_date ASC, group_title ASC, id ASC LIMIT 500';
  return db.prepare(sql).all(...params) as unknown as BazaarExpense[];
}

export function buildSuperAdminProfitSummary(options: {
  period?: ReportPeriodMode;
  date?: string;
  fromDate?: string;
  toDate?: string;
  month?: string;
  year?: string;
  sellerId?: number;
}): SuperAdminProfitSummary {
  const now = new Date();
  const todayPrefix = now.toISOString().slice(0, 10);
  const monthPrefix = now.toISOString().slice(0, 7);
  const yearPrefix = now.toISOString().slice(0, 4);

  const period: ReportPeriodMode = options.period ?? (options.date ? 'today' : 'today');
  const targetDate = options.date ?? todayPrefix;
  const targetMonth = options.month ?? monthPrefix;
  const targetYear = options.year ?? yearPrefix;
  const range = normalizeDateRange(options.fromDate, options.toDate, targetDate);

  let reportTypeLabel = 'تقرير يومي';
  let periodValue = targetDate;
  let scopeLabel = `تقرير يوم ${targetDate}`;

  if (period === 'range') {
    reportTypeLabel = 'تقرير فترة مخصصة';
    periodValue = `${range.start} ← ${range.end}`;
    scopeLabel = `التقرير من ${range.start} إلى ${range.end}`;
  } else if (period === 'month') {
    reportTypeLabel = 'تقرير شهري';
    periodValue = targetMonth;
    scopeLabel = `التقرير الشهري (${targetMonth})`;
  } else if (period === 'year') {
    reportTypeLabel = 'تقرير سنوي';
    periodValue = targetYear;
    scopeLabel = `التقرير السنوي (${targetYear})`;
  } else if (period === 'total') {
    reportTypeLabel = 'تقرير كلي شامل';
    periodValue = 'كامل الفترات';
    scopeLabel = 'التقرير الكلي الشامل';
  }

  const savedRates = listExchangeRates();
  const rateMap = new Map<string, number>();
  for (const r of savedRates) {
    if (r.rate_to_egp > 0) {
      rateMap.set(r.currency_name, Number(r.rate_to_egp));
    }
  }

  let invSql = `
    SELECT id, invoice_number, seller_id, seller_name_snapshot AS seller_name,
           currency_name, currency_symbol, created_at
    FROM invoices
    WHERE 1 = 1
  `;
  const invParams: Array<string | number> = [];

  if (period === 'today') {
    invSql += ' AND substr(created_at, 1, 10) = ?';
    invParams.push(targetDate);
  } else if (period === 'range') {
    invSql += ' AND substr(created_at, 1, 10) >= ? AND substr(created_at, 1, 10) <= ?';
    invParams.push(range.start, range.end);
  } else if (period === 'month') {
    invSql += ' AND substr(created_at, 1, 7) = ?';
    invParams.push(targetMonth);
  } else if (period === 'year') {
    invSql += ' AND substr(created_at, 1, 4) = ?';
    invParams.push(targetYear);
  }

  if (options.sellerId) {
    invSql += ' AND seller_id = ?';
    invParams.push(options.sellerId);
  }
  invSql += ' ORDER BY invoice_number ASC';

  const invRows = db.prepare(invSql).all(...invParams) as Array<{
    id: number;
    invoice_number: number;
    seller_id: number | null;
    seller_name: string;
    currency_name: string;
    currency_symbol: string;
    created_at: string;
  }>;

  let dmgSql = `
    SELECT dl.id, dl.product_id, dl.product_name_snapshot, dl.reported_by,
           COALESCE(u.name, 'حساب محذوف') AS reporter_name, dl.quantity, dl.unit_wholesale_price_snapshot,
           ROUND(dl.quantity * dl.unit_wholesale_price_snapshot, 2) AS total_wholesale_cost,
           dl.currency_name, dl.reason, dl.created_at
    FROM damage_logs dl
    LEFT JOIN users u ON u.id = dl.reported_by
    WHERE 1 = 1
  `;
  const dmgParams: Array<string | number> = [];
  if (period === 'today') {
    dmgSql += ' AND substr(dl.created_at, 1, 10) = ?';
    dmgParams.push(targetDate);
  } else if (period === 'range') {
    dmgSql += ' AND substr(dl.created_at, 1, 10) >= ? AND substr(dl.created_at, 1, 10) <= ?';
    dmgParams.push(range.start, range.end);
  } else if (period === 'month') {
    dmgSql += ' AND substr(dl.created_at, 1, 7) = ?';
    dmgParams.push(targetMonth);
  } else if (period === 'year') {
    dmgSql += ' AND substr(dl.created_at, 1, 4) = ?';
    dmgParams.push(targetYear);
  }
  if (options.sellerId) {
    dmgSql += ' AND dl.reported_by = ?';
    dmgParams.push(options.sellerId);
  }
  dmgSql += ' ORDER BY dl.id DESC';

  const damageLogs = db.prepare(dmgSql).all(...dmgParams) as unknown as DamageLogAdmin[];
  const totalDamagedPieces = damageLogs.reduce((acc, d) => acc + d.quantity, 0);
  const totalDamageCostEgp = Number(damageLogs.reduce((acc, d) => acc + d.total_wholesale_cost, 0).toFixed(2));

  const expenses = listBazaarExpenses(
    period === 'today'
      ? { date: targetDate }
      : period === 'range'
        ? { fromDate: range.start, toDate: range.end }
        : period === 'month'
          ? { month: targetMonth }
          : period === 'year'
            ? { year: targetYear }
            : undefined
  );
  const totalExpensesEgp = Number(expenses.reduce((acc, ex) => acc + Number(ex.amount_egp || 0), 0).toFixed(2));

  const userRates = new Map<number, number>();
  const userRows = db
    .prepare('SELECT id, name, role, commission_rate, fixed_salary, is_active FROM users ORDER BY id ASC')
    .all() as Array<{
    id: number;
    name: string;
    role: UserRole;
    commission_rate: number;
    fixed_salary: number;
    is_active: number;
  }>;
  for (const u of userRows) {
    userRates.set(u.id, Number(u.commission_rate ?? 0));
  }

  interface CurAcc {
    currency_name: string;
    currency_symbol: string;
    invoiceIds: Set<number>;
    pieces_sold: number;
    pieces_returned: number;
    net_sales: number;
    wholesale_cost_egp: number;
    commission_amount: number;
  }

  // Only populate currencies that actually appeared in sales (never force EGP first or show 0 EGP rows!)
  const currencyMap = new Map<string, CurAcc>();
  const ensureCurrency = (name: string, symbol: string): CurAcc => {
    const existing = currencyMap.get(name);
    if (existing) return existing;
    const created: CurAcc = {
      currency_name: name,
      currency_symbol: symbol,
      invoiceIds: new Set<number>(),
      pieces_sold: 0,
      pieces_returned: 0,
      net_sales: 0,
      wholesale_cost_egp: 0,
      commission_amount: 0,
    };
    currencyMap.set(name, created);
    return created;
  };

  const soldProductMap = new Map<string, SuperAdminSoldProductSummary>();
  const invoicesOut: Invoice[] = [];
  const invoiceCommissions: SuperAdminInvoiceCommission[] = [];
  const activeInvoiceIds = new Set<number>();

  if (invRows.length > 0) {
    const ids = invRows.map((r) => r.id);
    const placeholders = ids.map(() => '?').join(',');
    const items = db
      .prepare(
        `SELECT id, invoice_id, product_id, product_name_snapshot, quantity, unit_sell_price,
                unit_wholesale_price_snapshot, currency_name, currency_symbol, returned_quantity
         FROM invoice_items WHERE invoice_id IN (${placeholders}) ORDER BY id ASC`
      )
      .all(...ids) as unknown as InvoiceItemAdmin[];

    const reasons = db
      .prepare(
        `SELECT invoice_id, return_reason FROM return_requests WHERE invoice_id IN (${placeholders}) AND status IN ('PENDING', 'APPROVED', 'COMPLETED')`
      )
      .all(...ids) as Array<{ invoice_id: number; return_reason: string }>;

    const itemsByInv = new Map<number, InvoiceItemAdmin[]>();
    for (const item of items) {
      const arr = itemsByInv.get(item.invoice_id) ?? [];
      arr.push(item);
      itemsByInv.set(item.invoice_id, arr);
    }
    const reasonsByInv = new Map<number, string[]>();
    for (const r of reasons) {
      const arr = reasonsByInv.get(r.invoice_id) ?? [];
      arr.push(r.return_reason);
      reasonsByInv.set(r.invoice_id, arr);
    }

    for (const inv of invRows) {
      const invItems = itemsByInv.get(inv.id) ?? [];
      const sellerRate = inv.seller_id ? (userRates.get(inv.seller_id) ?? 0) : 0;
      let grossTotal = 0;
      let netTotal = 0;
      let activeCount = 0;
      let totalReturned = 0;

      for (const item of invItems) {
        const activeQty = Math.max(0, item.quantity - item.returned_quantity);
        const itemNet = activeQty * item.unit_sell_price;
        const itemWholesale = activeQty * item.unit_wholesale_price_snapshot;
        grossTotal += item.unit_sell_price * item.quantity;
        netTotal += itemNet;
        activeCount += activeQty;
        totalReturned += item.returned_quantity;

        const cAcc = ensureCurrency(item.currency_name, item.currency_symbol);
        cAcc.pieces_sold += activeQty;
        cAcc.pieces_returned += item.returned_quantity;
        cAcc.net_sales += itemNet;
        cAcc.wholesale_cost_egp += itemWholesale;
        cAcc.commission_amount += (itemNet * sellerRate) / 100;
        if (activeQty > 0) {
          cAcc.invoiceIds.add(inv.id);
          activeInvoiceIds.add(inv.id);
        }

        const spKey = `${item.product_name_snapshot}__${item.currency_name}`;
        const sp = soldProductMap.get(spKey) ?? {
          product_name: item.product_name_snapshot,
          currency_name: item.currency_name,
          currency_symbol: item.currency_symbol,
          pieces_sold: 0,
          pieces_returned: 0,
          net_sales: 0,
          wholesale_cost_egp: 0,
        };
        sp.pieces_sold += activeQty;
        sp.pieces_returned += item.returned_quantity;
        sp.net_sales += itemNet;
        sp.wholesale_cost_egp += itemWholesale;
        soldProductMap.set(spKey, sp);
      }

      const statusLabel: InvoiceStatusLabel =
        totalReturned === 0 ? 'مكتملة' : activeCount === 0 ? 'مسترجعة بالكامل' : 'مرتجع جزئي';

      const invCommissionAmount = Number(((netTotal * sellerRate) / 100).toFixed(2));
      const invRate = inv.currency_name === 'جنيه مصري' ? 1 : (rateMap.get(inv.currency_name) ?? null);
      const invCommissionEgp =
        invRate !== null && invRate > 0 ? Number((invCommissionAmount * invRate).toFixed(2)) : null;

      invoiceCommissions.push({
        invoice_id: inv.id,
        invoice_number: inv.invoice_number,
        created_at: inv.created_at,
        seller_id: inv.seller_id ?? 0,
        seller_name: inv.seller_name,
        commission_rate: sellerRate,
        currency_name: inv.currency_name,
        currency_symbol: inv.currency_symbol,
        net_sales: Number(netTotal.toFixed(2)),
        commission_amount: invCommissionAmount,
        commission_egp: invCommissionEgp,
      });

      invoicesOut.push({
        id: inv.id,
        invoice_number: inv.invoice_number,
        seller_id: inv.seller_id ?? 0,
        seller_name: inv.seller_name,
        currency_name: inv.currency_name,
        currency_symbol: inv.currency_symbol,
        created_at: inv.created_at,
        items: invItems,
        gross_total: Number(grossTotal.toFixed(2)),
        net_total: Number(netTotal.toFixed(2)),
        active_items_count: activeCount,
        status_label: statusLabel,
        return_reasons: reasonsByInv.get(inv.id) ?? [],
      });
    }
  }

  let totalPiecesSold = 0;
  let totalPiecesReturned = 0;
  let totalSalesEgp = 0;
  let coveredWholesaleCostEgp = 0;
  let allWholesaleCostEgp = 0;
  let totalCommissionsEgp = 0;
  const missingRateCurrencies: string[] = [];

  const currencies: SuperAdminCurrencyBreakdown[] = Array.from(currencyMap.values())
    .sort((a, b) => b.pieces_sold - a.pieces_sold || b.net_sales - a.net_sales)
    .map((c) => {
      const isEgp = c.currency_name === 'جنيه مصري';
      const rate = isEgp ? 1 : (rateMap.get(c.currency_name) ?? null);
      const hasRate = rate !== null && rate > 0;
      const convertedSales = hasRate ? Number((c.net_sales * rate).toFixed(2)) : null;
      const convertedComm = hasRate ? Number((c.commission_amount * rate).toFixed(2)) : null;
      const profitBeforeDamage = convertedSales !== null ? Number((convertedSales - c.wholesale_cost_egp).toFixed(2)) : null;

      totalPiecesSold += c.pieces_sold;
      totalPiecesReturned += c.pieces_returned;
      allWholesaleCostEgp += c.wholesale_cost_egp;

      if (convertedSales !== null) {
        totalSalesEgp += convertedSales;
        coveredWholesaleCostEgp += c.wholesale_cost_egp;
        totalCommissionsEgp += convertedComm ?? 0;
      } else if (c.net_sales > 0) {
        missingRateCurrencies.push(c.currency_name);
      }

      return {
        currency_name: c.currency_name,
        currency_symbol: c.currency_symbol,
        invoices_count: c.invoiceIds.size,
        pieces_sold: c.pieces_sold,
        pieces_returned: c.pieces_returned,
        net_sales: Number(c.net_sales.toFixed(2)),
        wholesale_cost_egp: Number(c.wholesale_cost_egp.toFixed(2)),
        commission_amount: Number(c.commission_amount.toFixed(2)),
        exchange_rate_to_egp: rate,
        converted_sales_egp: convertedSales,
        converted_commission_egp: convertedComm,
        profit_before_damage_egp: profitBeforeDamage,
      };
    });

  // Build seller payouts summary (Fixed Monthly Salary + Commission)
  const sellerStatsMap = new Map<
    number,
    {
      seller_id: number;
      seller_name: string;
      is_active: boolean;
      fixed_salary: number;
      commission_rate: number;
      invoices_count: number;
      commission_egp: number;
      has_missing_rate: boolean;
    }
  >();

  for (const u of userRows) {
    if (u.role !== 'SELLER') continue;
    if (options.sellerId && u.id !== options.sellerId) continue;
    sellerStatsMap.set(u.id, {
      seller_id: u.id,
      seller_name: u.name,
      is_active: Boolean(u.is_active),
      fixed_salary: Number(u.fixed_salary ?? 0),
      commission_rate: Number(u.commission_rate ?? 0),
      invoices_count: 0,
      commission_egp: 0,
      has_missing_rate: false,
    });
  }

  for (const ic of invoiceCommissions) {
    if (!ic.seller_id) continue;
    const existing = sellerStatsMap.get(ic.seller_id) ?? {
      seller_id: ic.seller_id,
      seller_name: ic.seller_name,
      is_active: false,
      fixed_salary: 0,
      commission_rate: ic.commission_rate,
      invoices_count: 0,
      commission_egp: 0,
      has_missing_rate: false,
    };
    existing.invoices_count += 1;
    if (ic.commission_egp !== null) {
      existing.commission_egp += ic.commission_egp;
    } else if (ic.net_sales > 0 && ic.commission_rate > 0) {
      existing.has_missing_rate = true;
    }
    sellerStatsMap.set(ic.seller_id, existing);
  }

  const sellerPayouts: SellerPayoutSummary[] = Array.from(sellerStatsMap.values())
    .filter((s) => (s.is_active && (s.fixed_salary > 0 || s.commission_rate > 0)) || s.invoices_count > 0)
    .map((s) => {
      const salaryApplied =
        period === 'month' && (s.is_active || s.invoices_count > 0) ? Number(s.fixed_salary.toFixed(2)) : 0;
      const commEgp = s.has_missing_rate ? null : Number(s.commission_egp.toFixed(2));
      return {
        seller_id: s.seller_id,
        seller_name: s.seller_name,
        is_active: s.is_active,
        fixed_salary: Number(s.fixed_salary.toFixed(2)),
        commission_rate: s.commission_rate,
        invoices_count: s.invoices_count,
        commission_egp: commEgp,
        salary_applied_egp: salaryApplied,
        total_due_egp: commEgp !== null ? Number((salaryApplied + commEgp).toFixed(2)) : null,
      };
    });

  const totalSalariesEgp = Number(
    sellerPayouts.reduce((sum, sp) => sum + sp.salary_applied_egp, 0).toFixed(2)
  );

  const supplierPurchasesData = !options.sellerId
    ? querySupplierPurchasesForPeriod(period, targetDate, range, targetMonth, targetYear)
    : {
        orders: [],
        totals: {
          orders_count: 0,
          received_count: 0,
          ordered_count: 0,
          total_pieces: 0,
          total_cost_egp: 0,
          total_paid_egp: 0,
          total_remaining_egp: 0,
        },
      };

  const totalSupplierPaidEgp = Number((supplierPurchasesData.totals.total_paid_egp ?? 0).toFixed(2));
  const grossProfitBeforeDamageEgp = Number((totalSalesEgp - coveredWholesaleCostEgp).toFixed(2));
  const profitAfterDamageEgp = Number((grossProfitBeforeDamageEgp - totalDamageCostEgp).toFixed(2));
  const finalNetProfitEgp = Number(
    (
      profitAfterDamageEgp -
      totalCommissionsEgp -
      totalSalariesEgp -
      totalExpensesEgp -
      totalSupplierPaidEgp
    ).toFixed(2)
  );

  const soldProducts = Array.from(soldProductMap.values())
    .map((sp) => ({
      ...sp,
      net_sales: Number(sp.net_sales.toFixed(2)),
      wholesale_cost_egp: Number(sp.wholesale_cost_egp.toFixed(2)),
    }))
    .sort((a, b) => b.pieces_sold - a.pieces_sold);

  return {
    scope_label: scopeLabel,
    report_type_label: reportTypeLabel,
    period_value: periodValue,
    date: period === 'today' ? targetDate : null,
    period,
    from_date: period === 'range' ? range.start : null,
    to_date: period === 'range' ? range.end : null,
    exchange_rates: savedRates,
    currencies,
    sold_products: soldProducts,
    invoices: invoicesOut,
    invoice_commissions: invoiceCommissions,
    seller_payouts: sellerPayouts,
    damage_logs: damageLogs,
    expenses,
    supplier_purchases: supplierPurchasesData.orders,
    supplier_purchases_totals: supplierPurchasesData.totals,
    missing_rate_currencies: missingRateCurrencies,
    totals: {
      total_active_invoices: activeInvoiceIds.size,
      total_pieces_sold: totalPiecesSold,
      total_pieces_returned: totalPiecesReturned,
      total_damaged_pieces: totalDamagedPieces,
      total_sales_egp: Number(totalSalesEgp.toFixed(2)),
      covered_wholesale_cost_egp: Number(coveredWholesaleCostEgp.toFixed(2)),
      all_wholesale_cost_egp: Number(allWholesaleCostEgp.toFixed(2)),
      gross_profit_before_damage_egp: grossProfitBeforeDamageEgp,
      total_damage_cost_egp: totalDamageCostEgp,
      profit_after_damage_egp: profitAfterDamageEgp,
      total_commissions_egp: Number(totalCommissionsEgp.toFixed(2)),
      total_salaries_egp: totalSalariesEgp,
      total_expenses_egp: totalExpensesEgp,
      total_supplier_paid_egp: totalSupplierPaidEgp,
      final_net_profit_egp: finalNetProfitEgp,
    },
  };
}

export function listCategories(): CategoryItem[] {
  return db
    .prepare(
      `SELECT c.id, c.name, c.created_at,
              (SELECT COUNT(*) FROM products p WHERE COALESCE(NULLIF(TRIM(p.category), ''), 'عام') = c.name) AS products_count
       FROM categories c
       ORDER BY CASE WHEN c.name = 'عام' THEN 0 ELSE 1 END, c.id ASC`
    )
    .all() as unknown as CategoryItem[];
}

export function buildBestSellersReport(
  period: BestSellersPeriod = 'all',
  category = 'ALL'
): BestSellersReport {
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const weekAgo = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const monthStr = todayStr.slice(0, 7);
  const yearStr = todayStr.slice(0, 4);

  const whereParts: string[] = [];
  const params: string[] = [];

  if (period === 'today') {
    whereParts.push('substr(inv.created_at, 1, 10) = ?');
    params.push(todayStr);
  } else if (period === 'week') {
    whereParts.push('substr(inv.created_at, 1, 10) >= ?');
    params.push(weekAgo);
  } else if (period === 'month') {
    whereParts.push('substr(inv.created_at, 1, 7) = ?');
    params.push(monthStr);
  } else if (period === 'year') {
    whereParts.push('substr(inv.created_at, 1, 4) = ?');
    params.push(yearStr);
  }

  const cleanCat = category.trim() || 'ALL';
  if (cleanCat !== 'ALL') {
    whereParts.push("COALESCE(NULLIF(TRIM(p.category), ''), 'عام') = ?");
    params.push(cleanCat);
  }

  const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `SELECT
         ii.invoice_id,
         ii.product_id,
         ii.product_name_snapshot,
         ii.quantity,
         ii.returned_quantity,
         ii.unit_sell_price,
         ii.currency_name,
         ii.currency_symbol,
         p.name AS current_name,
         p.sku,
         p.barcode,
         COALESCE(NULLIF(TRIM(p.category), ''), 'عام') AS category,
         p.stock_quantity AS current_stock,
         p.low_stock_alert
       FROM invoice_items ii
       JOIN invoices inv ON inv.id = ii.invoice_id
       LEFT JOIN products p ON p.id = ii.product_id
       ${whereClause}`
    )
    .all(...params) as Array<{
    invoice_id: number;
    product_id: number | null;
    product_name_snapshot: string;
    quantity: number;
    returned_quantity: number;
    unit_sell_price: number;
    currency_name: string;
    currency_symbol: string;
    current_name: string | null;
    sku: string | null;
    barcode: string | null;
    category: string;
    current_stock: number | null;
    low_stock_alert: number | null;
  }>;

  const grouped = new Map<
    string,
    {
      product_id: number | null;
      name: string;
      sku: string | null;
      barcode: string | null;
      category: string;
      current_stock: number | null;
      low_stock_alert: number | null;
      gross_sold_quantity: number;
      returned_quantity: number;
      net_sold_quantity: number;
      invoiceIds: Set<number>;
      currencies: Map<string, { currency_name: string; currency_symbol: string; net_sales: number }>;
    }
  >();

  let totalNetPieces = 0;
  let totalReturnedPieces = 0;

  for (const r of rows) {
    const key = r.product_id !== null ? `id:${r.product_id}` : `snap:${r.product_name_snapshot}`;
    const existing = grouped.get(key) ?? {
      product_id: r.product_id,
      name: r.current_name ?? r.product_name_snapshot,
      sku: r.sku ?? null,
      barcode: r.barcode ?? null,
      category: r.category || 'عام',
      current_stock: r.current_stock ?? null,
      low_stock_alert: r.low_stock_alert ?? null,
      gross_sold_quantity: 0,
      returned_quantity: 0,
      net_sold_quantity: 0,
      invoiceIds: new Set<number>(),
      currencies: new Map(),
    };

    const netQty = Math.max(0, r.quantity - r.returned_quantity);
    existing.gross_sold_quantity += r.quantity;
    existing.returned_quantity += r.returned_quantity;
    existing.net_sold_quantity += netQty;
    totalNetPieces += netQty;
    totalReturnedPieces += r.returned_quantity;

    if (netQty > 0) {
      existing.invoiceIds.add(r.invoice_id);
      const curBucket = existing.currencies.get(r.currency_name) ?? {
        currency_name: r.currency_name,
        currency_symbol: r.currency_symbol,
        net_sales: 0,
      };
      curBucket.net_sales += netQty * r.unit_sell_price;
      existing.currencies.set(r.currency_name, curBucket);
    }

    grouped.set(key, existing);
  }

  const outRows: BestSellerRow[] = Array.from(grouped.values())
    .map((g) => ({
      product_id: g.product_id,
      name: g.name,
      sku: g.sku,
      barcode: g.barcode,
      category: g.category,
      current_stock: g.current_stock,
      low_stock_alert: g.low_stock_alert,
      gross_sold_quantity: g.gross_sold_quantity,
      returned_quantity: g.returned_quantity,
      net_sold_quantity: g.net_sold_quantity,
      invoices_count: g.invoiceIds.size,
      currency_breakdown: Array.from(g.currencies.values()).map((c) => ({
        ...c,
        net_sales: Number(c.net_sales.toFixed(2)),
      })),
    }))
    .sort((a, b) => b.net_sold_quantity - a.net_sold_quantity || b.gross_sold_quantity - a.gross_sold_quantity);

  return {
    period,
    category: cleanCat,
    total_net_pieces_sold: totalNetPieces,
    total_returned_pieces: totalReturnedPieces,
    rows: outRows,
  };
}

export function buildSuppliersDashboardData(): SuppliersDashboardData {
  const orderRows = db
    .prepare(
      `SELECT
         so.id,
         so.supplier_id,
         s.name AS supplier_name,
         s.phone AS supplier_phone,
         so.product_id,
         p.name AS product_name,
         p.sku AS product_sku,
         so.item_name,
         so.category,
         so.quantity,
         so.unit_cost_egp,
         so.total_cost_egp,
         so.paid_egp,
         so.status,
         so.order_date,
         so.expected_date,
         so.received_at,
         so.notes,
         u.name AS created_by_name,
         so.created_at
       FROM supplier_orders so
       JOIN suppliers s ON s.id = so.supplier_id
       LEFT JOIN products p ON p.id = so.product_id
       LEFT JOIN users u ON u.id = so.created_by
       ORDER BY so.id DESC`
    )
    .all() as Array<{
    id: number;
    supplier_id: number;
    supplier_name: string;
    supplier_phone: string | null;
    product_id: number | null;
    product_name: string | null;
    product_sku: string | null;
    item_name: string;
    category: string;
    quantity: number;
    unit_cost_egp: number;
    total_cost_egp: number;
    paid_egp: number;
    status: 'ORDERED' | 'RECEIVED';
    order_date: string;
    expected_date: string | null;
    received_at: string | null;
    notes: string | null;
    created_by_name: string | null;
    created_at: string;
  }>;

  const orders: SupplierOrderItem[] = orderRows.map((o) => ({
    ...o,
    unit_cost_egp: Number(Number(o.unit_cost_egp || 0).toFixed(2)),
    total_cost_egp: Number(Number(o.total_cost_egp || 0).toFixed(2)),
    paid_egp: Number(Number(o.paid_egp || 0).toFixed(2)),
    remaining_egp: Number(Math.max(0, Number(o.total_cost_egp || 0) - Number(o.paid_egp || 0)).toFixed(2)),
  }));

  const supplierBaseRows = db
    .prepare('SELECT id, name, phone, specialty, address, notes, created_at FROM suppliers ORDER BY id DESC')
    .all() as Array<{
    id: number;
    name: string;
    phone: string | null;
    specialty: string | null;
    address: string | null;
    notes: string | null;
    created_at: string;
  }>;

  const supplierStats = new Map<
    number,
    {
      orders_count: number;
      ordered_count: number;
      received_count: number;
      total_cost_egp: number;
      total_paid_egp: number;
    }
  >();

  let orderedShipmentsCount = 0;
  let receivedShipmentsCount = 0;
  let orderedPiecesCount = 0;
  let receivedValueEgp = 0;
  let totalPaidEgp = 0;
  let totalBalanceDueEgp = 0;

  for (const o of orders) {
    const st = supplierStats.get(o.supplier_id) ?? {
      orders_count: 0,
      ordered_count: 0,
      received_count: 0,
      total_cost_egp: 0,
      total_paid_egp: 0,
    };
    st.orders_count += 1;
    if (o.status === 'ORDERED') {
      st.ordered_count += 1;
      orderedShipmentsCount += 1;
      orderedPiecesCount += o.quantity;
    } else {
      st.received_count += 1;
      receivedShipmentsCount += 1;
      receivedValueEgp += o.total_cost_egp;
    }
    st.total_cost_egp += o.total_cost_egp;
    st.total_paid_egp += o.paid_egp;
    supplierStats.set(o.supplier_id, st);

    totalPaidEgp += o.paid_egp;
    totalBalanceDueEgp += o.remaining_egp;
  }

  const suppliers: SupplierItem[] = supplierBaseRows.map((s) => {
    const st = supplierStats.get(s.id) ?? {
      orders_count: 0,
      ordered_count: 0,
      received_count: 0,
      total_cost_egp: 0,
      total_paid_egp: 0,
    };
    return {
      ...s,
      orders_count: st.orders_count,
      ordered_count: st.ordered_count,
      received_count: st.received_count,
      total_cost_egp: Number(st.total_cost_egp.toFixed(2)),
      total_paid_egp: Number(st.total_paid_egp.toFixed(2)),
      balance_due_egp: Number(Math.max(0, st.total_cost_egp - st.total_paid_egp).toFixed(2)),
    };
  });

  return {
    suppliers,
    orders,
    totals: {
      suppliers_count: suppliers.length,
      ordered_shipments_count: orderedShipmentsCount,
      received_shipments_count: receivedShipmentsCount,
      ordered_pieces_count: orderedPiecesCount,
      received_value_egp: Number(receivedValueEgp.toFixed(2)),
      total_paid_egp: Number(totalPaidEgp.toFixed(2)),
      total_balance_due_egp: Number(totalBalanceDueEgp.toFixed(2)),
    },
  };
}
