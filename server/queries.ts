import { dbAll, dbGet, dbInsert, dbRun, parsePermissions, sqlGreatest, sqlRound2 } from './db.ts';
import { matchesCategory, matchesSearch } from '../src/utils/search.ts';
import type {
  BazaarExpense,
  BestSellerRow,
  BestSellersPeriod,
  BestSellersReport,
  CategoryItem,
  ChatMessage,
  ChatThreadParticipant,
  ChatThreadSummary,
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

export interface DbUserRow {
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
    id: Number(row.id),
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

export async function getUserById(userId: number): Promise<DbUserRow | undefined> {
  return dbGet<DbUserRow>('SELECT * FROM users WHERE id = ?', [userId]);
}

export async function listProducts(
  role: UserRole,
  canViewStock = true
): Promise<ProductAdmin[] | ProductSeller[]> {
  if (role === 'SELLER') {
    const rows = await dbAll<Omit<ProductSeller, 'stock_quantity'> & { stock_quantity: number }>(
      "SELECT id, name, sku, barcode, COALESCE(NULLIF(TRIM(category), ''), 'عام') AS category, stock_quantity, low_stock_alert, min_selling_price, created_at, updated_at FROM products ORDER BY id DESC"
    );
    if (!canViewStock) {
      return rows.map((r) => ({
        ...r,
        in_stock: Number(r.stock_quantity) > 0,
        stock_quantity: null,
      }));
    }
    return rows.map((r) => ({
      ...r,
      in_stock: Number(r.stock_quantity) > 0,
    }));
  }
  return dbAll<ProductAdmin>(
    "SELECT id, name, sku, barcode, COALESCE(NULLIF(TRIM(category), ''), 'عام') AS category, stock_quantity, low_stock_alert, wholesale_price, min_selling_price, created_at, updated_at FROM products ORDER BY id DESC"
  );
}

export async function listInvoices(
  role: UserRole,
  userId: number,
  filterSellerId?: number
): Promise<Invoice[]> {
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
  sql += ' ORDER BY i.invoice_number DESC LIMIT 5000';

  const invoiceRows = await dbAll<{
    id: number;
    invoice_number: number;
    seller_id: number;
    seller_name: string;
    currency_name: string;
    currency_symbol: string;
    created_at: string;
  }>(sql, params);

  if (invoiceRows.length === 0) return [];

  const ids = invoiceRows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');

  const itemSelect =
    role === 'SELLER'
      ? `SELECT id, invoice_id, product_id, product_name_snapshot, quantity, unit_sell_price, currency_name, currency_symbol, returned_quantity FROM invoice_items WHERE invoice_id IN (${placeholders}) ORDER BY id ASC`
      : `SELECT id, invoice_id, product_id, product_name_snapshot, quantity, unit_sell_price, unit_wholesale_price_snapshot, currency_name, currency_symbol, returned_quantity FROM invoice_items WHERE invoice_id IN (${placeholders}) ORDER BY id ASC`;

  const items = await dbAll<InvoiceItemAdmin | InvoiceItemSeller>(itemSelect, ids);

  const returnReasonsRows = await dbAll<{ invoice_id: number; return_reason: string; status: string }>(
    `SELECT invoice_id, return_reason, status FROM return_requests WHERE invoice_id IN (${placeholders}) AND status IN ('PENDING', 'APPROVED', 'COMPLETED')`,
    ids
  );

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

  return invoiceRows
    .map((inv) => {
      const invItems = itemsByInvoice.get(inv.id) ?? [];
      let grossTotal = 0;
      let netTotal = 0;
      let activeItemsCount = 0;
      let totalReturned = 0;
      for (const item of invItems) {
        const qty = Number(item.quantity);
        const retQty = Number(item.returned_quantity);
        const sellPrice = Number(item.unit_sell_price);
        grossTotal += sellPrice * qty;
        const activeQty = Math.max(0, qty - retQty);
        netTotal += sellPrice * activeQty;
        activeItemsCount += activeQty;
        totalReturned += retQty;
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
    })
    .sort((a, b) => a.invoice_number - b.invoice_number);
}

export async function listReturnRequests(role: UserRole, userId: number): Promise<ReturnRequest[]> {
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
  sql += ' ORDER BY rr.id DESC LIMIT 1000';
  return dbAll<ReturnRequest>(sql, params);
}

export async function listDamageLogs(role: UserRole): Promise<DamageLogAdmin[] | DamageLogSeller[]> {
  if (role === 'SELLER') {
    return dbAll<DamageLogSeller>(
      `SELECT dl.id, dl.product_id, dl.product_name_snapshot, dl.reported_by,
              COALESCE(u.name, 'حساب محذوف') AS reporter_name, dl.quantity, dl.reason, dl.created_at
       FROM damage_logs dl
       LEFT JOIN users u ON u.id = dl.reported_by
       ORDER BY dl.id DESC LIMIT 1000`
    );
  }
  return dbAll<DamageLogAdmin>(
    `SELECT dl.id, dl.product_id, dl.product_name_snapshot, dl.reported_by,
            COALESCE(u.name, 'حساب محذوف') AS reporter_name, dl.quantity, dl.unit_wholesale_price_snapshot,
            ${sqlRound2('dl.quantity * dl.unit_wholesale_price_snapshot')} AS total_wholesale_cost,
            dl.currency_name, dl.reason, dl.created_at
     FROM damage_logs dl
     LEFT JOIN users u ON u.id = dl.reported_by
     ORDER BY dl.id DESC LIMIT 1000`
  );
}

export async function listNotesForUser(role: UserRole, userId: number): Promise<NoteItem[]> {
  const rows = await dbAll<{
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
  }>(
    `SELECT n.id, n.author_id, COALESCE(u.name, 'حساب محذوف') AS author_name, COALESCE(u.role, 'SELLER') AS author_role,
            u.avatar_url AS author_avatar_url,
            n.target_user_id, tu.name AS target_user_name, n.content, n.is_read, n.created_at
     FROM notes n
     LEFT JOIN users u ON u.id = n.author_id
     LEFT JOIN users tu ON tu.id = n.target_user_id
     ORDER BY n.id DESC LIMIT 150`
  );

  const reads = await dbAll<{
    note_id: number;
    user_id: number;
    user_name: string;
  }>(
    `SELECT nr.note_id, nr.user_id, u.name AS user_name
     FROM note_reads nr
     JOIN users u ON u.id = nr.user_id`
  );
  const readUsersMap = new Map<number, Map<number, string>>();
  for (const r of reads) {
    const m = readUsersMap.get(r.note_id) ?? new Map<number, string>();
    m.set(r.user_id, r.user_name);
    readUsersMap.set(r.note_id, m);
  }

  return rows
    .filter((n) => {
      if (role === 'SUPER_ADMIN' || role === 'ADMIN') return true;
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

const CHAT_SELECT_SQL = `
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

export async function listChatMessages(userId: number, peerId: number | null): Promise<ChatMessage[]> {
  if (peerId === null) {
    const rows = await dbAll<RawChatRow>(`${CHAT_SELECT_SQL} WHERE cm.receiver_id IS NULL ORDER BY cm.id DESC LIMIT 300`);
    return rows.reverse().map(mapChatRow);
  }
  const rows = await dbAll<RawChatRow>(
    `${CHAT_SELECT_SQL}
     WHERE (cm.sender_id = ? AND cm.receiver_id = ?)
        OR (cm.sender_id = ? AND cm.receiver_id = ?)
     ORDER BY cm.id DESC LIMIT 300`,
    [userId, peerId, peerId, userId]
  );
  return rows.reverse().map(mapChatRow);
}

export async function listPairChatMessagesForAdmin(userAId: number, userBId: number): Promise<ChatMessage[]> {
  const rows = await dbAll<RawChatRow>(
    `${CHAT_SELECT_SQL}
     WHERE (cm.sender_id = ? AND cm.receiver_id = ?)
        OR (cm.sender_id = ? AND cm.receiver_id = ?)
     ORDER BY cm.id DESC LIMIT 300`,
    [userAId, userBId, userBId, userAId]
  );
  return rows.reverse().map(mapChatRow);
}

export async function listAllChatThreadsForAdmin(): Promise<ChatThreadSummary[]> {
  const userRows = await dbAll<{
    id: number;
    name: string;
    role: UserRole;
    job_title: string | null;
    avatar_url: string | null;
    is_active: number;
  }>('SELECT id, name, role, job_title, avatar_url, is_active FROM users');

  const userMap = new Map<number, ChatThreadParticipant>();
  for (const u of userRows) {
    userMap.set(Number(u.id), {
      id: Number(u.id),
      name: u.name,
      role: u.role,
      job_title: u.job_title ?? null,
      avatar_url: u.avatar_url ?? null,
      is_active: Boolean(u.is_active),
    });
  }

  const threads: ChatThreadSummary[] = [];

  const groupAgg = await dbGet<{ cnt: number; max_id: number | null }>(
    'SELECT COUNT(*) AS cnt, MAX(id) AS max_id FROM chat_messages WHERE receiver_id IS NULL'
  );
  if (groupAgg && Number(groupAgg.cnt) > 0 && groupAgg.max_id) {
    const lastGroupMsg = await dbGet<{
      message: string;
      attachment_name: string | null;
      attachment_type: string | null;
      created_at: string;
      sender_name: string;
    }>(
      `SELECT cm.message, cm.attachment_name, cm.attachment_type, cm.created_at, u.name AS sender_name
       FROM chat_messages cm
       JOIN users u ON u.id = cm.sender_id
       WHERE cm.id = ?`,
      [Number(groupAgg.max_id)]
    );
    if (lastGroupMsg) {
      threads.push({
        thread_id: 'group',
        is_group: true,
        user_a: null,
        user_b: null,
        messages_count: Number(groupAgg.cnt),
        last_message: lastGroupMsg.message,
        last_sender_name: lastGroupMsg.sender_name,
        last_attachment_name: lastGroupMsg.attachment_name,
        last_attachment_type: lastGroupMsg.attachment_type,
        last_message_at: lastGroupMsg.created_at,
      });
    }
  }

  const pairAggs = await dbAll<{
    user_a_id: number;
    user_b_id: number;
    messages_count: number;
    last_message_id: number;
  }>(
    `SELECT
       CASE WHEN sender_id < receiver_id THEN sender_id ELSE receiver_id END AS user_a_id,
       CASE WHEN sender_id < receiver_id THEN receiver_id ELSE sender_id END AS user_b_id,
       COUNT(*) AS messages_count,
       MAX(id) AS last_message_id
     FROM chat_messages
     WHERE receiver_id IS NOT NULL
     GROUP BY 1, 2
     ORDER BY MAX(id) DESC`
  );

  for (const pair of pairAggs) {
    const msgId = Number(pair.last_message_id);
    const lastMsg = await dbGet<{
      message: string;
      attachment_name: string | null;
      attachment_type: string | null;
      created_at: string;
      sender_name: string;
    }>(
      `SELECT cm.message, cm.attachment_name, cm.attachment_type, cm.created_at, u.name AS sender_name
       FROM chat_messages cm
       JOIN users u ON u.id = cm.sender_id
       WHERE cm.id = ?`,
      [msgId]
    );
    if (!lastMsg) continue;
    const ua = Number(pair.user_a_id);
    const ub = Number(pair.user_b_id);
    threads.push({
      thread_id: `pair:${ua}:${ub}`,
      is_group: false,
      user_a: userMap.get(ua) ?? {
        id: ua,
        name: `مستخدم #${ua}`,
        role: 'SELLER',
        is_active: false,
      },
      user_b: userMap.get(ub) ?? {
        id: ub,
        name: `مستخدم #${ub}`,
        role: 'SELLER',
        is_active: false,
      },
      messages_count: Number(pair.messages_count),
      last_message: lastMsg.message,
      last_sender_name: lastMsg.sender_name,
      last_attachment_name: lastMsg.attachment_name,
      last_attachment_type: lastMsg.attachment_type,
      last_message_at: lastMsg.created_at,
    });
  }

  threads.sort((a, b) => b.last_message_at.localeCompare(a.last_message_at));
  return threads;
}

export async function buildDashboardData(): Promise<DashboardData> {
  const now = new Date();
  const todayPrefix = now.toISOString().slice(0, 10); // YYYY-MM-DD
  const monthPrefix = now.toISOString().slice(0, 7); // YYYY-MM

  const allItems = await dbAll<{
    invoice_id: number;
    quantity: number;
    returned_quantity: number;
    unit_sell_price: number;
    unit_wholesale_price_snapshot: number;
    currency_name: string;
    currency_symbol: string;
    created_at: string;
  }>(
    `SELECT ii.invoice_id, ii.quantity, ii.returned_quantity, ii.unit_sell_price,
            ii.unit_wholesale_price_snapshot, ii.currency_name, ii.currency_symbol,
            inv.created_at
     FROM invoice_items ii
     JOIN invoices inv ON inv.id = ii.invoice_id`
  );

  const damages = await dbAll<{
    quantity: number;
    unit_wholesale_price_snapshot: number;
    created_at: string;
  }>('SELECT quantity, unit_wholesale_price_snapshot, created_at FROM damage_logs');

  let todayDamageCost = 0;
  let monthDamageCost = 0;
  let totalDamageCost = 0;
  let todayDamagedPieces = 0;

  for (const d of damages) {
    const qty = Number(d.quantity);
    const cost = qty * Number(d.unit_wholesale_price_snapshot);
    totalDamageCost += cost;
    if (d.created_at.startsWith(monthPrefix)) {
      monthDamageCost += cost;
    }
    if (d.created_at.startsWith(todayPrefix)) {
      todayDamageCost += cost;
      todayDamagedPieces += qty;
    }
  }

  const supplierOrderRows = await dbAll<{
    paid_egp: number;
    order_date: string;
    received_at: string | null;
  }>('SELECT paid_egp, order_date, received_at FROM supplier_orders');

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

  ensureCurrency('جنيه مصري', 'ج.م');
  ensureCurrency('دولار', '$');
  ensureCurrency('يورو', '€');

  const hourlyBuckets = new Map<
    string,
    { hour: string; currency_name: string; currency_symbol: string; sales: number; invoiceIds: Set<number> }
  >();
  const weeklyBuckets = new Map<
    string,
    { label: string; currency_name: string; currency_symbol: string; sales: number; invoiceIds: Set<number> }
  >();
  const monthlyBuckets = new Map<
    string,
    { label: string; currency_name: string; currency_symbol: string; sales: number; invoiceIds: Set<number> }
  >();

  const sevenDaysAgo = new Date(now);
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
  const weekStartPrefix = sevenDaysAgo.toISOString().slice(0, 10);

  for (const item of allItems) {
    const activeQty = Math.max(0, Number(item.quantity) - Number(item.returned_quantity));
    const sales = activeQty * Number(item.unit_sell_price);
    const isEgp = item.currency_name === 'جنيه مصري';
    const profit = isEgp ? sales - activeQty * Number(item.unit_wholesale_price_snapshot) : sales;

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

  const lowStockProducts = await dbAll<ProductAdmin>(
    "SELECT id, name, sku, COALESCE(NULLIF(TRIM(category), ''), 'عام') AS category, stock_quantity, low_stock_alert, wholesale_price, min_selling_price, created_at, updated_at FROM products WHERE stock_quantity <= low_stock_alert ORDER BY stock_quantity ASC"
  );

  const topSellingRaw = await dbAll<TopSellingProduct>(
    `SELECT p.id AS product_id, p.name, p.sku, p.stock_quantity, p.low_stock_alert,
            COALESCE(SUM(ii.quantity - ii.returned_quantity), 0) AS sold_quantity
     FROM products p
     LEFT JOIN invoice_items ii ON ii.product_id = p.id
     GROUP BY p.id, p.name, p.sku, p.stock_quantity, p.low_stock_alert
     ORDER BY sold_quantity DESC, p.stock_quantity DESC
     LIMIT 6`
  );
  const topSellingProducts = topSellingRaw.map((row) => ({
    ...row,
    sold_quantity: Number(row.sold_quantity ?? 0),
  }));

  const pendingReturnsRow = await dbGet<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM return_requests WHERE status = 'PENDING'"
  );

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

  const latestInvoices = (await listInvoices('SUPER_ADMIN', 0)).slice(-12).reverse();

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
    pending_returns_count: Number(pendingReturnsRow?.cnt ?? 0),
    hourly_chart: hourlyChart,
    weekly_chart: weeklyChart,
    monthly_chart: monthlyChart,
    latest_invoices: latestInvoices,
  };
}

export async function buildStocktakingData(): Promise<StocktakingRow[]> {
  const products = await dbAll<{
    id: number;
    name: string;
    sku: string | null;
    barcode: string | null;
    category: string;
    stock_quantity: number;
    wholesale_price: number;
    min_selling_price: number;
  }>(
    "SELECT id, name, sku, barcode, COALESCE(NULLIF(TRIM(category), ''), 'عام') AS category, stock_quantity, wholesale_price, min_selling_price FROM products ORDER BY id DESC"
  );

  const salesRows = await dbAll<{ product_id: number; sold_qty: number; ret_qty: number }>(
    `SELECT product_id, COALESCE(SUM(quantity - returned_quantity), 0) AS sold_qty,
            COALESCE(SUM(returned_quantity), 0) AS ret_qty
     FROM invoice_items
     WHERE product_id IS NOT NULL
     GROUP BY product_id`
  );

  const reasonRows = await dbAll<{ product_id: number; return_reason: string }>(
    `SELECT ii.product_id, rr.return_reason
     FROM return_requests rr
     JOIN invoice_items ii ON ii.id = rr.invoice_item_id
     WHERE ii.product_id IS NOT NULL AND rr.status = 'COMPLETED'`
  );

  const damageRows = await dbAll<{ product_id: number; dmg_qty: number; dmg_cost: number }>(
    `SELECT product_id, COALESCE(SUM(quantity), 0) AS dmg_qty,
            COALESCE(SUM(quantity * unit_wholesale_price_snapshot), 0) AS dmg_cost
     FROM damage_logs
     WHERE product_id IS NOT NULL
     GROUP BY product_id`
  );

  const countRows = await dbAll<{ product_id: number; actual_count: number; updated_at: string }>(
    'SELECT product_id, actual_count, updated_at FROM stocktaking_counts'
  );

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
    const actual = c ? Number(c.actual_count) : null;
    const bookStock = Number(p.stock_quantity);
    return {
      product_id: p.id,
      name: p.name,
      sku: p.sku,
      barcode: p.barcode ?? null,
      category: p.category,
      book_stock: bookStock,
      sold_quantity: Number(s?.sold_qty ?? 0),
      returned_quantity: Number(s?.ret_qty ?? 0),
      return_reasons: reasonsMap.get(p.id) ?? [],
      damaged_quantity: Number(d?.dmg_qty ?? 0),
      damaged_wholesale_cost_egp: Number(Number(d?.dmg_cost ?? 0).toFixed(2)),
      wholesale_price: Number(p.wholesale_price),
      min_selling_price: Number(p.min_selling_price),
      actual_count: actual,
      variance: actual !== null ? actual - bookStock : null,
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

async function querySupplierPurchasesForPeriod(
  period: ReportPeriodMode,
  targetDate: string,
  range: { start: string; end: string },
  targetMonth: string,
  targetYear: string
): Promise<{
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
}> {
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

  const rows = await dbAll<{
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
  }>(sql, params);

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

export async function buildDailyCommissionReport(
  dateOrOptions: string | ReportQueryFilter,
  legacySellerIdFilter?: number
): Promise<DailyCommissionReport> {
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

  const users = await dbAll<{ id: number; name: string; role: UserRole; commission_rate: number; fixed_salary: number }>(
    'SELECT id, name, role, commission_rate, fixed_salary FROM users'
  );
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

  const invRows = await dbAll<{
    id: number;
    invoice_number: number;
    seller_id: number;
    seller_name: string;
    currency_name: string;
    currency_symbol: string;
    created_at: string;
  }>(sql, params);

  let dmgSql = `
    SELECT dl.id, dl.product_id, dl.product_name_snapshot, dl.reported_by,
           COALESCE(u.name, 'حساب محذوف') AS reporter_name, dl.quantity, dl.unit_wholesale_price_snapshot,
           ${sqlRound2('dl.quantity * dl.unit_wholesale_price_snapshot')} AS total_wholesale_cost,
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
  const damageLogs = await dbAll<DamageLogAdmin>(dmgSql, dmgParams);
  const totalDamageCostEgp = Number(
    damageLogs.reduce((acc, d) => acc + Number(d.total_wholesale_cost ?? 0), 0).toFixed(2)
  );
  const totalDamagedPieces = damageLogs.reduce((acc, d) => acc + Number(d.quantity ?? 0), 0);

  const supplierPurchasesData = !sellerIdFilter
    ? await querySupplierPurchasesForPeriod(period, targetDate, range, targetMonth, targetYear)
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
  const items = await dbAll<InvoiceItemAdmin>(
    `SELECT id, invoice_id, product_id, product_name_snapshot, quantity, unit_sell_price,
            unit_wholesale_price_snapshot, currency_name, currency_symbol, returned_quantity
     FROM invoice_items WHERE invoice_id IN (${placeholders}) ORDER BY id ASC`,
    ids
  );

  const reasons = await dbAll<{ invoice_id: number; return_reason: string }>(
    `SELECT invoice_id, return_reason FROM return_requests WHERE invoice_id IN (${placeholders}) AND status IN ('PENDING', 'APPROVED', 'COMPLETED')`,
    ids
  );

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
      const qty = Number(item.quantity);
      const retQty = Number(item.returned_quantity);
      const sellPrice = Number(item.unit_sell_price);
      grossTotal += sellPrice * qty;
      const activeQty = Math.max(0, qty - retQty);
      const itemNet = sellPrice * activeQty;
      netTotal += itemNet;
      activeCount += activeQty;
      totalReturned += retQty;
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

export async function getUnreadChatSummary(userId: number): Promise<ChatUnreadSummary> {
  const readRows = await dbAll<{ thread_key: string; last_read_id: number }>(
    'SELECT thread_key, last_read_id FROM chat_reads WHERE user_id = ?',
    [userId]
  );

  const readMap = new Map<string, number>();
  for (const r of readRows) {
    readMap.set(r.thread_key, Number(r.last_read_id ?? 0));
  }

  const groupLastReadId = readMap.get('group') ?? 0;
  const groupRow = await dbGet<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt
     FROM chat_messages
     WHERE receiver_id IS NULL AND sender_id != ? AND id > ?`,
    [userId, groupLastReadId]
  );
  const groupUnread = Number(groupRow?.cnt ?? 0);

  const dmRows = await dbAll<{ sender_id: number; cnt: number }>(
    `SELECT sender_id, COUNT(*) AS cnt
     FROM chat_messages
     WHERE receiver_id = ? AND is_read = 0
     GROUP BY sender_id`,
    [userId]
  );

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

export async function getUnseenDamageCount(userId: number, role: UserRole): Promise<number> {
  if (role !== 'SUPER_ADMIN' && role !== 'ADMIN') return 0;
  const row = await dbGet<{ last_seen_damage_id: number }>(
    'SELECT last_seen_damage_id FROM damage_reads WHERE user_id = ?',
    [userId]
  );
  const lastSeenId = Number(row?.last_seen_damage_id ?? 0);

  const countRow = await dbGet<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt
     FROM damage_logs
     WHERE id > ? AND COALESCE(reported_by, 0) != ?`,
    [lastSeenId, userId]
  );

  return Number(countRow?.cnt ?? 0);
}

export async function insertActivityNotification(params: {
  kind: LiveNotification['kind'];
  title: string;
  message: string;
  actorId: number | null;
  targetRole: 'ALL' | 'ADMIN' | 'USER';
  targetUserId?: number | null;
  peerId?: number | 'group';
  refId?: number;
  createdAt?: string;
}): Promise<LiveNotification> {
  const createdAt = params.createdAt ?? new Date().toISOString();
  const peerStr = params.peerId !== undefined ? String(params.peerId) : null;
  const dbId = await dbInsert(
    `INSERT INTO activity_notifications (kind, title, message, actor_id, target_role, target_user_id, peer_id, ref_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.kind,
      params.title,
      params.message,
      params.actorId,
      params.targetRole,
      params.targetUserId ?? null,
      peerStr,
      params.refId ?? null,
      createdAt,
    ]
  );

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

export function getServerAlertDismissKeys(n: LiveNotification): string[] {
  const keys = [`id:${n.id}`];
  if (n.ref_id !== undefined && n.ref_id !== null) {
    if (n.kind === 'LOW_STOCK') {
      keys.push(`low:${n.ref_id}:${n.created_at}`);
    } else {
      keys.push(`ref:${n.kind}:${n.ref_id}`);
    }
  }
  return keys;
}

export async function dismissAlertKeysForUser(userId: number, rawKeys: string[]): Promise<number> {
  const uniqueKeys = Array.from(
    new Set(
      rawKeys
        .filter((k): k is string => typeof k === 'string')
        .map((k) => k.trim())
        .filter((k) => k.length > 0 && k.length <= 200)
    )
  ).slice(0, 200);

  if (uniqueKeys.length === 0) return 0;
  const now = new Date().toISOString();
  for (const key of uniqueKeys) {
    await dbRun(
      `INSERT INTO user_dismissed_alerts (user_id, dismiss_key, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, dismiss_key) DO NOTHING`,
      [userId, key, now]
    );
  }
  return uniqueKeys.length;
}

export async function clearActivityAlertsForUser(
  userId: number,
  role?: UserRole,
  perms?: SellerPermissions
): Promise<number> {
  if (role && perms) {
    const active = await buildActiveAlertsForUser(role, userId, perms);
    if (active.length > 0) {
      const keysToDismiss: string[] = [];
      for (const item of active) {
        keysToDismiss.push(...getServerAlertDismissKeys(item));
      }
      await dismissAlertKeysForUser(userId, keysToDismiss);
    }
  }

  const maxRow = await dbGet<{ max_id: number }>('SELECT COALESCE(MAX(id), 0) AS max_id FROM activity_notifications');
  const maxId = Number(maxRow?.max_id ?? 0);
  const now = new Date().toISOString();
  await dbRun(
    `INSERT INTO user_notification_cursors (user_id, last_cleared_id, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET last_cleared_id = ${sqlGreatest(
       'user_notification_cursors.last_cleared_id',
       'excluded.last_cleared_id'
     )}, updated_at = excluded.updated_at`,
    [userId, maxId, now]
  );
  return maxId;
}

export async function buildActiveAlertsForUser(
  role: UserRole,
  userId: number,
  perms: SellerPermissions
): Promise<LiveNotification[]> {
  const alerts: LiveNotification[] = [];
  const isAdmin = role === 'SUPER_ADMIN' || role === 'ADMIN';
  const coveredKindRef = new Set<string>();

  const cursorRow = await dbGet<{ last_cleared_id: number }>(
    'SELECT last_cleared_id FROM user_notification_cursors WHERE user_id = ?',
    [userId]
  );
  const lastClearedId = Number(cursorRow?.last_cleared_id ?? 0);
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const activityRows = await dbAll<{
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
  }>(
    `SELECT id, kind, title, message, actor_id, target_role, target_user_id, peer_id, ref_id, created_at
     FROM activity_notifications
     WHERE id > ?
       AND created_at >= ?
       AND COALESCE(actor_id, 0) != ?
     ORDER BY id DESC
     LIMIT 45`,
    [lastClearedId, sevenDaysAgo, userId]
  );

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
    const lowStock = await dbAll<{
      id: number;
      name: string;
      stock_quantity: number;
      low_stock_alert: number;
      updated_at: string;
    }>(
      'SELECT id, name, stock_quantity, low_stock_alert, updated_at FROM products WHERE stock_quantity <= low_stock_alert ORDER BY stock_quantity ASC LIMIT 15'
    );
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

    const pendingReturns = await dbAll<{
      id: number;
      invoice_number: number;
      product_name_snapshot: string;
      return_quantity: number;
      return_reason: string;
      created_at: string;
    }>(
      `SELECT rr.id, inv.invoice_number, ii.product_name_snapshot, rr.return_quantity, rr.return_reason, rr.created_at
       FROM return_requests rr
       JOIN invoices inv ON inv.id = rr.invoice_id
       JOIN invoice_items ii ON ii.id = rr.invoice_item_id
       WHERE rr.status = 'PENDING'
       ORDER BY rr.id DESC LIMIT 15`
    );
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

    const damageReadRow = await dbGet<{ last_seen_damage_id: number }>(
      'SELECT last_seen_damage_id FROM damage_reads WHERE user_id = ?',
      [userId]
    );
    const lastSeenDamageId = Number(damageReadRow?.last_seen_damage_id ?? 0);

    const unseenDamages = await dbAll<{
      id: number;
      product_name_snapshot: string;
      quantity: number;
      reason: string;
      created_at: string;
      reporter_name: string;
    }>(
      `SELECT dl.id, dl.product_name_snapshot, dl.quantity, dl.reason, dl.created_at,
              COALESCE(u.name, 'حساب محذوف') AS reporter_name
       FROM damage_logs dl
       LEFT JOIN users u ON u.id = dl.reported_by
       WHERE dl.id > ? AND COALESCE(dl.reported_by, 0) != ?
       ORDER BY dl.id DESC LIMIT 15`,
      [lastSeenDamageId, userId]
    );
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

    const unreadTeamNotes = await dbAll<{
      id: number;
      author_name: string;
      content: string;
      created_at: string;
    }>(
      `SELECT n.id, COALESCE(u.name, 'عضو فريق') AS author_name, n.content, n.created_at
       FROM notes n
       LEFT JOIN users u ON u.id = n.author_id
       LEFT JOIN note_reads nr ON nr.note_id = n.id AND nr.user_id = ?
       WHERE n.author_id != ? AND nr.note_id IS NULL AND (n.target_user_id IS NULL OR n.target_user_id = ?)
       ORDER BY n.id DESC LIMIT 15`,
      [userId, userId, userId]
    );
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
      const approvedReturns = await dbAll<{
        id: number;
        invoice_number: number;
        product_name_snapshot: string;
        return_quantity: number;
        approved_at: string | null;
        created_at: string;
      }>(
        `SELECT rr.id, inv.invoice_number, ii.product_name_snapshot, rr.return_quantity, rr.approved_at, rr.created_at
         FROM return_requests rr
         JOIN invoices inv ON inv.id = rr.invoice_id
         JOIN invoice_items ii ON ii.id = rr.invoice_item_id
         WHERE rr.status = 'APPROVED' AND (rr.requested_by = ? OR inv.seller_id = ?)
         ORDER BY rr.id DESC LIMIT 15`,
        [userId, userId]
      );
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
      const unreadAdminNotes = await dbAll<{
        id: number;
        author_name: string;
        content: string;
        created_at: string;
      }>(
        `SELECT n.id, COALESCE(u.name, 'الإدارة') AS author_name, n.content, n.created_at
         FROM notes n
         LEFT JOIN users u ON u.id = n.author_id
         LEFT JOIN note_reads nr ON nr.note_id = n.id AND nr.user_id = ?
         WHERE u.role IN ('SUPER_ADMIN', 'ADMIN')
           AND (n.target_user_id IS NULL OR n.target_user_id = ?)
           AND nr.note_id IS NULL
         ORDER BY n.id DESC LIMIT 15`,
        [userId, userId]
      );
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

  if (isAdmin || perms.can_use_notes_chat) {
    const formatChatAlertPreview = (msg: string, attName: string | null, attType: string | null) => {
      if (msg.trim()) return msg;
      if (attType?.startsWith('image/')) return '📷 صورة مرفقة';
      if (attName) return `📎 ملف: ${attName}`;
      return 'رسالة جديدة';
    };

    const unreadDirectMessages = await dbAll<{
      id: number;
      sender_id: number;
      sender_name: string;
      message: string;
      attachment_name: string | null;
      attachment_type: string | null;
      created_at: string;
    }>(
      `SELECT cm.id, cm.sender_id, u.name AS sender_name, cm.message, cm.attachment_name, cm.attachment_type, cm.created_at
       FROM chat_messages cm
       JOIN users u ON u.id = cm.sender_id
       WHERE cm.receiver_id = ? AND cm.is_read = 0
       ORDER BY cm.id DESC LIMIT 12`,
      [userId]
    );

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

    const groupReadRow = await dbGet<{ last_read_id: number }>(
      "SELECT last_read_id FROM chat_reads WHERE user_id = ? AND thread_key = 'group'",
      [userId]
    );
    const groupLastReadId = Number(groupReadRow?.last_read_id ?? 0);

    const unreadGroupMessages = await dbAll<{
      id: number;
      sender_id: number;
      sender_name: string;
      message: string;
      attachment_name: string | null;
      attachment_type: string | null;
      created_at: string;
    }>(
      `SELECT cm.id, cm.sender_id, u.name AS sender_name, cm.message, cm.attachment_name, cm.attachment_type, cm.created_at
       FROM chat_messages cm
       JOIN users u ON u.id = cm.sender_id
       WHERE cm.receiver_id IS NULL AND cm.sender_id != ? AND cm.id > ?
       ORDER BY cm.id DESC LIMIT 10`,
      [userId, groupLastReadId]
    );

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

  const dismissedRows = await dbAll<{ dismiss_key: string }>(
    'SELECT dismiss_key FROM user_dismissed_alerts WHERE user_id = ?',
    [userId]
  );
  const dismissedKeys = new Set(dismissedRows.map((r) => r.dismiss_key));
  const visibleAlerts =
    dismissedKeys.size === 0
      ? alerts
      : alerts.filter((a) => !getServerAlertDismissKeys(a).some((k) => dismissedKeys.has(k)));

  visibleAlerts.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return visibleAlerts.slice(0, 35);
}

export async function listExchangeRates(): Promise<CurrencyExchangeRate[]> {
  return dbAll<CurrencyExchangeRate>(
    'SELECT currency_name, rate_to_egp, updated_at FROM currency_exchange_rates ORDER BY currency_name ASC'
  );
}

export async function listBazaarExpenses(filter?: {
  date?: string;
  fromDate?: string;
  toDate?: string;
  month?: string;
  year?: string;
}): Promise<BazaarExpense[]> {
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
  sql += ' ORDER BY expense_date ASC, group_title ASC, id ASC LIMIT 2000';
  return dbAll<BazaarExpense>(sql, params);
}

export async function buildSuperAdminProfitSummary(options: {
  period?: ReportPeriodMode;
  date?: string;
  fromDate?: string;
  toDate?: string;
  month?: string;
  year?: string;
  sellerId?: number;
}): Promise<SuperAdminProfitSummary> {
  const now = new Date();
  const todayPrefix = now.toISOString().slice(0, 10);
  const monthPrefix = now.toISOString().slice(0, 7);
  const yearPrefix = now.toISOString().slice(0, 4);

  const period: ReportPeriodMode = options.period ?? 'today';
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

  const savedRates = await listExchangeRates();
  const rateMap = new Map<string, number>();
  for (const r of savedRates) {
    if (Number(r.rate_to_egp) > 0) {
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

  const invRows = await dbAll<{
    id: number;
    invoice_number: number;
    seller_id: number | null;
    seller_name: string;
    currency_name: string;
    currency_symbol: string;
    created_at: string;
  }>(invSql, invParams);

  let dmgSql = `
    SELECT dl.id, dl.product_id, dl.product_name_snapshot, dl.reported_by,
           COALESCE(u.name, 'حساب محذوف') AS reporter_name, dl.quantity, dl.unit_wholesale_price_snapshot,
           ${sqlRound2('dl.quantity * dl.unit_wholesale_price_snapshot')} AS total_wholesale_cost,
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

  const damageLogs = await dbAll<DamageLogAdmin>(dmgSql, dmgParams);
  const totalDamagedPieces = damageLogs.reduce((acc, d) => acc + Number(d.quantity ?? 0), 0);
  const totalDamageCostEgp = Number(
    damageLogs.reduce((acc, d) => acc + Number(d.total_wholesale_cost ?? 0), 0).toFixed(2)
  );

  const expenses = await listBazaarExpenses(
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
  const userRows = await dbAll<{
    id: number;
    name: string;
    role: UserRole;
    commission_rate: number;
    fixed_salary: number;
    is_active: number;
  }>('SELECT id, name, role, commission_rate, fixed_salary, is_active FROM users ORDER BY id ASC');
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
    const items = await dbAll<InvoiceItemAdmin>(
      `SELECT id, invoice_id, product_id, product_name_snapshot, quantity, unit_sell_price,
              unit_wholesale_price_snapshot, currency_name, currency_symbol, returned_quantity
       FROM invoice_items WHERE invoice_id IN (${placeholders}) ORDER BY id ASC`,
      ids
    );

    const reasons = await dbAll<{ invoice_id: number; return_reason: string }>(
      `SELECT invoice_id, return_reason FROM return_requests WHERE invoice_id IN (${placeholders}) AND status IN ('PENDING', 'APPROVED', 'COMPLETED')`,
      ids
    );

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
        const qty = Number(item.quantity);
        const retQty = Number(item.returned_quantity);
        const sellPrice = Number(item.unit_sell_price);
        const wholesalePrice = Number(item.unit_wholesale_price_snapshot);
        const activeQty = Math.max(0, qty - retQty);
        const itemNet = activeQty * sellPrice;
        const itemWholesale = activeQty * wholesalePrice;
        grossTotal += sellPrice * qty;
        netTotal += itemNet;
        activeCount += activeQty;
        totalReturned += retQty;

        const cAcc = ensureCurrency(item.currency_name, item.currency_symbol);
        cAcc.pieces_sold += activeQty;
        cAcc.pieces_returned += retQty;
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
        sp.pieces_returned += retQty;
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
    const uid = Number(u.id);
    const matchesSelected = options.sellerId !== undefined && uid === Number(options.sellerId);
    if (!matchesSelected && u.role !== 'SELLER') continue;
    if (options.sellerId !== undefined && !matchesSelected) continue;
    sellerStatsMap.set(uid, {
      seller_id: uid,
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
    ? await querySupplierPurchasesForPeriod(period, targetDate, range, targetMonth, targetYear)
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

export async function listCategories(): Promise<CategoryItem[]> {
  const rows = await dbAll<CategoryItem>(
    `SELECT c.id, c.name, c.created_at,
            (SELECT COUNT(*) FROM products p WHERE COALESCE(NULLIF(TRIM(p.category), ''), 'عام') = c.name) AS products_count
     FROM categories c
     ORDER BY CASE WHEN c.name = 'عام' THEN 0 ELSE 1 END, c.id ASC`
  );
  return rows.map((r) => ({
    ...r,
    products_count: Number(r.products_count ?? 0),
  }));
}

export async function buildBestSellersReport(
  period: BestSellersPeriod = 'all',
  category = 'ALL',
  searchQuery = ''
): Promise<BestSellersReport> {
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
  const cleanSearch = searchQuery.trim();

  const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

  const rows = await dbAll<{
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
  }>(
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
     ${whereClause}`,
    params
  );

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
    if (cleanCat !== 'ALL' && !matchesCategory(cleanCat, r.category)) continue;
    if (
      cleanSearch &&
      !matchesSearch(cleanSearch, r.current_name, r.product_name_snapshot, r.sku, r.barcode, r.category)
    ) {
      continue;
    }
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

    const qty = Number(r.quantity);
    const retQty = Number(r.returned_quantity);
    const netQty = Math.max(0, qty - retQty);
    existing.gross_sold_quantity += qty;
    existing.returned_quantity += retQty;
    existing.net_sold_quantity += netQty;
    totalNetPieces += netQty;
    totalReturnedPieces += retQty;

    if (netQty > 0) {
      existing.invoiceIds.add(r.invoice_id);
      const curBucket = existing.currencies.get(r.currency_name) ?? {
        currency_name: r.currency_name,
        currency_symbol: r.currency_symbol,
        net_sales: 0,
      };
      curBucket.net_sales += netQty * Number(r.unit_sell_price);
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

export async function buildSuppliersDashboardData(): Promise<SuppliersDashboardData> {
  const orderRows = await dbAll<{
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
  }>(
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
  );

  const orders: SupplierOrderItem[] = orderRows.map((o) => ({
    ...o,
    quantity: Number(o.quantity ?? 0),
    unit_cost_egp: Number(Number(o.unit_cost_egp || 0).toFixed(2)),
    total_cost_egp: Number(Number(o.total_cost_egp || 0).toFixed(2)),
    paid_egp: Number(Number(o.paid_egp || 0).toFixed(2)),
    remaining_egp: Number(Math.max(0, Number(o.total_cost_egp || 0) - Number(o.paid_egp || 0)).toFixed(2)),
  }));

  const supplierBaseRows = await dbAll<{
    id: number;
    name: string;
    phone: string | null;
    specialty: string | null;
    address: string | null;
    notes: string | null;
    created_at: string;
  }>('SELECT id, name, phone, specialty, address, notes, created_at FROM suppliers ORDER BY id DESC');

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
