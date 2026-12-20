export type UserRole = 'SUPER_ADMIN' | 'ADMIN' | 'SELLER';

export interface SellerPermissions {
  can_view_stock: boolean;
  can_sell: boolean;
  can_report_damage: boolean;
  can_request_return: boolean;
  can_use_notes_chat: boolean;
}

export const DEFAULT_SELLER_PERMISSIONS: SellerPermissions = {
  can_view_stock: true,
  can_sell: true,
  can_report_damage: true,
  can_request_return: true,
  can_use_notes_chat: true,
};

export interface PublicUser {
  id: number;
  name: string;
  username: string;
  role: UserRole;
  job_title?: string | null;
  custom_permissions: SellerPermissions;
  commission_rate: number;
  fixed_salary: number;
  has_salary?: boolean;
  has_commission?: boolean;
  avatar_url?: string | null;
  is_active: boolean;
  created_at: string;
}

export function getUserRoleDisplay(u: Pick<PublicUser, 'role' | 'job_title'>): string {
  if (u.role === 'SUPER_ADMIN') return 'الأدمن الأساسي';
  const custom = u.job_title?.trim();
  if (custom) return custom;
  return u.role === 'ADMIN' ? 'الأدمن المعين' : 'بائع';
}

export interface ChatAvatarSettings {
  group_avatar_url: string | null;
  team_avatar_url: string | null;
}

export interface SystemSettings {
  system_name: string;
  system_logo_url: string | null;
  system_logo_badge_url?: string | null;
  group_avatar_url: string | null;
  team_avatar_url: string | null;
  theme_primary_color?: string | null;
  theme_accent_color?: string | null;
  theme_bg_color?: string | null;
  invoice_primary_color?: string | null;
  invoice_accent_color?: string | null;
}

export interface ProductSeller {
  id: number;
  name: string;
  sku: string | null;
  barcode?: string | null;
  category: string;
  stock_quantity: number | null;
  in_stock?: boolean;
  low_stock_alert: number;
  min_selling_price: number;
  created_at: string;
  updated_at: string;
}

export interface ProductAdmin extends Omit<ProductSeller, 'stock_quantity'> {
  stock_quantity: number;
  wholesale_price: number;
}

export interface CategoryItem {
  id: number;
  name: string;
  products_count: number;
  created_at: string;
}

export interface InvoiceItemSeller {
  id: number;
  invoice_id: number;
  product_id: number | null;
  product_name_snapshot: string;
  quantity: number;
  unit_sell_price: number;
  currency_name: string;
  currency_symbol: string;
  returned_quantity: number;
}

export interface InvoiceItemAdmin extends InvoiceItemSeller {
  unit_wholesale_price_snapshot: number;
}

export type InvoiceStatusLabel = 'مكتملة' | 'مرتجع جزئي' | 'مسترجعة بالكامل';

export interface Invoice {
  id: number;
  invoice_number: number;
  seller_id: number;
  seller_name: string;
  currency_name: string;
  currency_symbol: string;
  created_at: string;
  items: (InvoiceItemAdmin | InvoiceItemSeller)[];
  net_total: number;
  gross_total: number;
  active_items_count: number;
  status_label: InvoiceStatusLabel;
  return_reasons: string[];
}

export type ReturnStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'COMPLETED';

export interface ReturnRequest {
  id: number;
  invoice_id: number;
  invoice_number: number;
  invoice_item_id: number;
  product_name_snapshot: string;
  seller_id: number;
  seller_name: string;
  requested_by: number;
  requested_by_name: string;
  approved_by: number | null;
  approved_by_name: string | null;
  return_quantity: number;
  return_reason: string;
  unit_sell_price: number;
  currency_name: string;
  currency_symbol: string;
  status: ReturnStatus;
  created_at: string;
  approved_at: string | null;
  completed_at: string | null;
}

export interface DamageLogSeller {
  id: number;
  product_id: number | null;
  product_name_snapshot: string;
  reported_by: number;
  reporter_name: string;
  quantity: number;
  reason: string;
  created_at: string;
}

export interface DamageLogAdmin extends DamageLogSeller {
  unit_wholesale_price_snapshot: number;
  total_wholesale_cost: number;
  currency_name: string;
}

export interface NoteItem {
  id: number;
  author_id: number;
  author_name: string;
  author_role: UserRole;
  author_avatar_url?: string | null;
  target_user_id: number | null;
  target_user_name: string | null;
  content: string;
  is_read: boolean;
  read_by_current_user: boolean;
  read_count: number;
  read_by_names: string[];
  created_at: string;
}

export interface ChatReplyPreview {
  id: number;
  sender_id: number;
  sender_name: string;
  message: string;
  attachment_name?: string | null;
  attachment_type?: string | null;
}

export interface ChatMessage {
  id: number;
  sender_id: number;
  sender_name: string;
  sender_role: UserRole;
  sender_avatar_url?: string | null;
  receiver_id: number | null;
  message: string;
  reply_to_id?: number | null;
  reply_to?: ChatReplyPreview | null;
  attachment_name?: string | null;
  attachment_type?: string | null;
  attachment_url?: string | null;
  attachment_size?: number | null;
  is_read: boolean;
  created_at: string;
}

export interface ChatThreadParticipant {
  id: number;
  name: string;
  role: UserRole;
  job_title?: string | null;
  avatar_url?: string | null;
  is_active: boolean;
}

export interface ChatThreadSummary {
  thread_id: string;
  is_group: boolean;
  user_a: ChatThreadParticipant | null;
  user_b: ChatThreadParticipant | null;
  messages_count: number;
  last_message: string;
  last_sender_name: string | null;
  last_attachment_name: string | null;
  last_attachment_type: string | null;
  last_message_at: string;
}

export interface CurrencySummaryAdmin {
  currency_name: string;
  currency_symbol: string;
  today_sales: number;
  today_profit: number;
  today_invoices_count: number;
  today_items_sold: number;
  month_sales: number;
  month_profit: number;
  total_sales: number;
  total_profit: number;
}

export interface DashboardChartPoint {
  label: string;
  currency_name: string;
  currency_symbol: string;
  sales: number;
  orders: number;
}

export interface TopSellingProduct {
  product_id: number;
  name: string;
  sku: string | null;
  stock_quantity: number;
  low_stock_alert: number;
  sold_quantity: number;
}

export interface DashboardData {
  currencies: CurrencySummaryAdmin[];
  today_damage_cost_egp: number;
  month_damage_cost_egp: number;
  total_damage_cost_egp: number;
  today_supplier_paid_egp: number;
  month_supplier_paid_egp: number;
  total_supplier_paid_egp: number;
  today_damaged_pieces: number;
  low_stock_products: ProductAdmin[];
  top_selling_products: TopSellingProduct[];
  pending_returns_count: number;
  hourly_chart: Array<{
    hour: string;
    currency_name: string;
    currency_symbol: string;
    sales: number;
    orders: number;
  }>;
  weekly_chart: DashboardChartPoint[];
  monthly_chart: DashboardChartPoint[];
  latest_invoices: Invoice[];
}

export interface StocktakingRow {
  product_id: number;
  name: string;
  sku: string | null;
  barcode?: string | null;
  category: string;
  book_stock: number;
  sold_quantity: number;
  returned_quantity: number;
  return_reasons: string[];
  damaged_quantity: number;
  damaged_wholesale_cost_egp: number;
  wholesale_price: number;
  min_selling_price: number;
  actual_count: number | null;
  variance: number | null;
  updated_at: string | null;
}

export interface DailyCommissionSellerRow {
  seller_id: number;
  seller_name: string;
  commission_rate: number;
  fixed_salary: number;
  invoices_count: number;
  items_sold: number;
  currency_totals: Array<{
    currency_name: string;
    currency_symbol: string;
    net_sales: number;
    commission_amount: number;
  }>;
}

export type ReportPeriodMode = 'today' | 'range' | 'month' | 'year' | 'total';

export interface DailyCommissionReport {
  date: string;
  period?: ReportPeriodMode;
  period_label?: string;
  from_date?: string | null;
  to_date?: string | null;
  sellers: DailyCommissionSellerRow[];
  invoices: Invoice[];
  damage_logs: DamageLogAdmin[];
  total_damage_cost_egp: number;
  total_damaged_pieces: number;
  supplier_purchases?: SupplierOrderItem[];
  supplier_purchases_totals?: {
    orders_count: number;
    received_count: number;
    ordered_count: number;
    total_pieces: number;
    total_cost_egp: number;
    total_paid_egp: number;
    total_remaining_egp: number;
  };
}

export interface LiveNotification {
  id: string;
  kind:
    | 'LOW_STOCK'
    | 'SALE'
    | 'RETURN_REQUEST'
    | 'RETURN_APPROVED'
    | 'RETURN_REJECTED'
    | 'RETURN_COMPLETED'
    | 'NOTE'
    | 'DAMAGE'
    | 'CHAT'
    | 'APP_UPDATE';
  title: string;
  message: string;
  created_at: string;
  peer_id?: number | 'group';
  ref_id?: number;
}

export interface ChatUnreadSummary {
  total_unread: number;
  group_unread: number;
  by_peer: Record<number, number>;
}

export interface AlertsResponse {
  alerts: LiveNotification[];
  chat_unread: ChatUnreadSummary;
  unseen_damage_count: number;
}

export interface CurrencyExchangeRate {
  currency_name: string;
  rate_to_egp: number;
  updated_at: string;
}

export interface SuperAdminCurrencyBreakdown {
  currency_name: string;
  currency_symbol: string;
  invoices_count: number;
  pieces_sold: number;
  pieces_returned: number;
  net_sales: number;
  wholesale_cost_egp: number;
  commission_amount: number;
  exchange_rate_to_egp: number | null;
  converted_sales_egp: number | null;
  converted_commission_egp: number | null;
  profit_before_damage_egp: number | null;
}

export interface SuperAdminSoldProductSummary {
  product_name: string;
  currency_name: string;
  currency_symbol: string;
  pieces_sold: number;
  pieces_returned: number;
  net_sales: number;
  wholesale_cost_egp: number;
}

export interface BazaarExpense {
  id: number;
  group_title: string;
  title: string;
  category: string;
  amount_egp: number;
  expense_date: string;
  notes: string | null;
  created_by: number | null;
  created_at: string;
}

export interface SuperAdminInvoiceCommission {
  invoice_id: number;
  invoice_number: number;
  created_at: string;
  seller_id: number;
  seller_name: string;
  commission_rate: number;
  currency_name: string;
  currency_symbol: string;
  net_sales: number;
  commission_amount: number;
  commission_egp: number | null;
}

export interface SellerPayoutSummary {
  seller_id: number;
  seller_name: string;
  is_active: boolean;
  fixed_salary: number;
  commission_rate: number;
  invoices_count: number;
  commission_egp: number | null;
  salary_applied_egp: number;
  total_due_egp: number | null;
}

export interface SuperAdminProfitSummary {
  scope_label: string;
  report_type_label: string;
  period_value: string;
  date: string | null;
  period: ReportPeriodMode | null;
  from_date?: string | null;
  to_date?: string | null;
  exchange_rates: CurrencyExchangeRate[];
  currencies: SuperAdminCurrencyBreakdown[];
  sold_products: SuperAdminSoldProductSummary[];
  invoices: Invoice[];
  invoice_commissions: SuperAdminInvoiceCommission[];
  seller_payouts: SellerPayoutSummary[];
  damage_logs: DamageLogAdmin[];
  expenses: BazaarExpense[];
  supplier_purchases?: SupplierOrderItem[];
  supplier_purchases_totals?: {
    orders_count: number;
    received_count: number;
    ordered_count: number;
    total_pieces: number;
    total_cost_egp: number;
    total_paid_egp: number;
    total_remaining_egp: number;
  };
  missing_rate_currencies: string[];
  totals: {
    total_active_invoices: number;
    total_pieces_sold: number;
    total_pieces_returned: number;
    total_damaged_pieces: number;
    total_sales_egp: number;
    covered_wholesale_cost_egp: number;
    all_wholesale_cost_egp: number;
    gross_profit_before_damage_egp: number;
    total_damage_cost_egp: number;
    profit_after_damage_egp: number;
    total_commissions_egp: number;
    total_salaries_egp: number;
    total_expenses_egp: number;
    total_supplier_paid_egp: number;
    final_net_profit_egp: number;
  };
}

export type BestSellersPeriod = 'today' | 'week' | 'month' | 'year' | 'all';

export interface BestSellerRow {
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
  invoices_count: number;
  currency_breakdown: Array<{
    currency_name: string;
    currency_symbol: string;
    net_sales: number;
  }>;
}

export interface BestSellersReport {
  period: BestSellersPeriod;
  category: string;
  total_net_pieces_sold: number;
  total_returned_pieces: number;
  rows: BestSellerRow[];
}

export type SupplierOrderStatus = 'ORDERED' | 'RECEIVED';

export interface SupplierItem {
  id: number;
  name: string;
  phone: string | null;
  specialty: string | null;
  address: string | null;
  notes: string | null;
  created_at: string;
  orders_count: number;
  ordered_count: number;
  received_count: number;
  total_cost_egp: number;
  total_paid_egp: number;
  balance_due_egp: number;
}

export interface SupplierOrderItem {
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
  remaining_egp: number;
  status: SupplierOrderStatus;
  order_date: string;
  expected_date: string | null;
  received_at: string | null;
  notes: string | null;
  created_by_name: string | null;
  created_at: string;
}

export interface SuppliersDashboardData {
  suppliers: SupplierItem[];
  orders: SupplierOrderItem[];
  totals: {
    suppliers_count: number;
    ordered_shipments_count: number;
    received_shipments_count: number;
    ordered_pieces_count: number;
    received_value_egp: number;
    total_paid_egp: number;
    total_balance_due_egp: number;
  };
}
