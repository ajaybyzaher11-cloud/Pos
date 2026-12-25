import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArrowUpRight, PackageCheck, RotateCcw, TrendingUp } from 'lucide-react';
import { formatMoney, formatTimeOnly } from '../api.ts';
import type { DashboardChartPoint, DashboardData } from '../types.ts';

interface DashboardViewProps {
  data: DashboardData | null;
  loading: boolean;
  onNavigate: (tab: string) => void;
}

type PeriodKey = 'today' | 'month' | 'total';
type ChartRangeKey = 'today' | 'week' | 'month';

export const DashboardView: React.FC<DashboardViewProps> = ({ data, loading, onNavigate }) => {
  const [period, setPeriod] = useState<PeriodKey>('today');
  const [chartRange, setChartRange] = useState<ChartRangeKey>('today');
  const [chartCurrency, setChartCurrency] = useState<string>('جنيه مصري');
  const [userPickedRange, setUserPickedRange] = useState(false);
  const [userPickedCurrency, setUserPickedCurrency] = useState(false);

  useEffect(() => {
    if (!data) return;
    if (!userPickedRange) {
      if (data.hourly_chart.length > 0) {
        setChartRange('today');
      } else if (data.weekly_chart.length > 0) {
        setChartRange('week');
      } else if (data.monthly_chart.length > 0) {
        setChartRange('month');
      }
    }
  }, [data, userPickedRange]);

  useEffect(() => {
    if (!data) return;
    const series =
      chartRange === 'today'
        ? data.hourly_chart
        : chartRange === 'week'
          ? data.weekly_chart
          : data.monthly_chart;
    if (series.length > 0 && !series.some((pt) => pt.currency_name === chartCurrency)) {
      if (!userPickedCurrency || series.every((pt) => pt.currency_name !== chartCurrency)) {
        setChartCurrency(series[0].currency_name);
      }
    }
  }, [data, chartRange, chartCurrency, userPickedCurrency]);

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-36 bg-white border border-[#E5E1D8] rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-72 bg-white border border-[#E5E1D8] rounded-xl animate-pulse" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="bg-white border border-[#E5E1D8] rounded-xl p-8 text-center text-slate-600">
        تعذر تحميل بيانات لوحة التحكم.
      </div>
    );
  }

  const periodLabel = period === 'today' ? 'اليوم' : period === 'month' ? 'هذا الشهر' : 'الإجمالي الكلي';
  const damageCostForPeriod =
    period === 'today'
      ? data.today_damage_cost_egp
      : period === 'month'
        ? data.month_damage_cost_egp
        : data.total_damage_cost_egp;

  const supplierPaidForPeriod =
    period === 'today'
      ? data.today_supplier_paid_egp
      : period === 'month'
        ? data.month_supplier_paid_egp
        : data.total_supplier_paid_egp;

  const rawChartSeries: DashboardChartPoint[] =
    chartRange === 'today'
      ? data.hourly_chart.map((h) => ({
          label: h.hour,
          currency_name: h.currency_name,
          currency_symbol: h.currency_symbol,
          sales: h.sales,
          orders: h.orders,
        }))
      : chartRange === 'week'
        ? data.weekly_chart
        : data.monthly_chart;

  const filteredChart = rawChartSeries.filter((h) => h.currency_name === chartCurrency);
  const maxChartSales = Math.max(...filteredChart.map((h) => h.sales), 1);

  const totalItemsSoldToday = data.currencies.reduce((acc, c) => acc + c.today_items_sold, 0);
  const totalInvoicesToday = data.currencies.reduce((acc, c) => acc + c.today_invoices_count, 0);

  return (
    <div className="space-y-6">
      {/* Period Switcher + Currency Independence Notice */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#132238]">لوحة التحكم الرئيسية</h2>
          <p className="text-sm text-slate-600">
            كل عملة تُجمع وتُحسب بشكل مستقل دون تحويل أسعار صرف — الهالك ومشتريات البضائع المسددة يُخصمان من صافي الجنيه المصري
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-white border border-[#E5E1D8] rounded-lg">
          {(
            [
              { id: 'today', label: 'اليوم' },
              { id: 'month', label: 'الشهر' },
              { id: 'total', label: 'الكل' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setPeriod(tab.id)}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                period === tab.id ? 'bg-[#132238] text-white' : 'text-slate-600 hover:text-[#132238]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Independent Currency KPI Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {data.currencies.map((cur) => {
          const sales =
            period === 'today' ? cur.today_sales : period === 'month' ? cur.month_sales : cur.total_sales;
          const profit =
            period === 'today' ? cur.today_profit : period === 'month' ? cur.month_profit : cur.total_profit;
          return (
            <div
              key={cur.currency_name}
              className="bg-white border border-[#E5E1D8] rounded-xl p-5 flex flex-col justify-between gap-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="text-xs font-semibold text-slate-500">العملة</span>
                  <h3 className="text-lg font-bold text-[#132238] mt-0.5">{cur.currency_name}</h3>
                </div>
                <span className="text-xs text-slate-500 whitespace-nowrap">{periodLabel}</span>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[#F0EDE6]">
                <div>
                  <span className="text-xs text-slate-500 block">إجمالي المبيعات</span>
                  <span className="text-lg font-bold text-[#132238] font-mono-num mt-0.5 block">
                    {formatMoney(sales, cur.currency_symbol)}
                  </span>
                </div>
                <div>
                  <span className="text-xs text-slate-500 block">صافي المكسب</span>
                  <span
                    className={`text-lg font-bold font-mono-num mt-0.5 block ${
                      profit < 0 ? 'text-red-700' : 'text-emerald-700'
                    }`}
                  >
                    {formatMoney(profit, cur.currency_symbol)}
                  </span>
                </div>
              </div>

              {period === 'today' && (
                <div className="text-xs text-slate-500 flex items-center justify-between pt-2 border-t border-[#F0EDE6]">
                  <span className="font-mono-num">{cur.today_invoices_count} فاتورة اليوم</span>
                  <span className="font-mono-num">{cur.today_items_sold} قطعة مباعة</span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Quick Operational & Chart Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Quick Stats & Alerts */}
        <div className="bg-white border border-[#E5E1D8] rounded-xl p-5 space-y-4">
          <h3 className="text-base font-bold text-[#132238]">إحصائيات سريعة وتنبيهات</h3>

          <div className="space-y-3">
            <div className="flex items-center justify-between py-2.5 border-b border-[#F0EDE6]">
              <span className="text-sm text-slate-600">إجمالي القطع المباعة اليوم</span>
              <span className="text-base font-bold text-[#132238] font-mono-num">{totalItemsSoldToday} قطعة</span>
            </div>
            <div className="flex items-center justify-between py-2.5 border-b border-[#F0EDE6]">
              <span className="text-sm text-slate-600">فواتير اليوم (كل العملات)</span>
              <span className="text-base font-bold text-[#132238] font-mono-num">{totalInvoicesToday} فاتورة</span>
            </div>
            <div className="flex items-center justify-between py-2.5 border-b border-[#F0EDE6]">
              <span className="text-sm text-slate-600">تكلفة الهالك بسعر الجملة ({periodLabel})</span>
              <span className="text-base font-bold text-red-700 font-mono-num">
                {formatMoney(damageCostForPeriod, 'ج.م')}
              </span>
            </div>
            <div className="flex items-center justify-between py-2.5 border-b border-[#F0EDE6]">
              <span className="text-sm text-slate-600">مشتريات البضائع المسددة ({periodLabel})</span>
              <span className="text-base font-bold text-red-700 font-mono-num">
                {formatMoney(supplierPaidForPeriod, 'ج.م')}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1">
            <button
              onClick={() => onNavigate('returns')}
              className="p-3 rounded-lg bg-[#FAF8F3] border border-[#E5E1D8] hover:border-[#C89B3C] text-right transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between text-amber-700 mb-1">
                <RotateCcw className="w-4 h-4" />
                <ArrowUpRight className="w-4 h-4" />
              </div>
              <div className="text-lg font-bold text-[#132238] font-mono-num">{data.pending_returns_count}</div>
              <div className="text-xs text-slate-600">طلبات استرجاع معلقة</div>
            </button>

            <button
              onClick={() => onNavigate('inventory')}
              className="p-3 rounded-lg bg-[#FAF8F3] border border-[#E5E1D8] hover:border-[#C89B3C] text-right transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between text-red-700 mb-1">
                <AlertTriangle className="w-4 h-4" />
                <ArrowUpRight className="w-4 h-4" />
              </div>
              <div className="text-lg font-bold text-[#132238] font-mono-num">{data.low_stock_products.length}</div>
              <div className="text-xs text-slate-600">أصناف منخفضة المخزون</div>
            </button>
          </div>
        </div>

        {/* Multi-Range Sales Chart (Today / Week / Month per Currency Independently) */}
        <div className="lg:col-span-2 bg-white border border-[#E5E1D8] rounded-xl p-5 flex flex-col justify-between">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-5 h-5 text-[#C89B3C]" />
              <h3 className="text-base font-bold text-[#132238]">
                {chartRange === 'today'
                  ? 'رسم بياني للمبيعات اليومية بالساعة'
                  : chartRange === 'week'
                    ? 'رسم بياني لمبيعات آخر 7 أيام'
                    : 'رسم بياني لمبيعات الشهر الحالي'}
              </h3>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 bg-[#F6F5F0] rounded-lg">
                {(
                  [
                    { id: 'today', label: 'اليوم' },
                    { id: 'week', label: 'الأسبوع' },
                    { id: 'month', label: 'الشهر' },
                  ] as const
                ).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      setUserPickedRange(true);
                      setChartRange(r.id);
                    }}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      chartRange === r.id ? 'bg-white text-[#132238] font-bold shadow-xs' : 'text-slate-600 hover:text-[#132238]'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1 p-1 bg-[#F6F5F0] rounded-lg">
                {data.currencies.map((c) => (
                  <button
                    key={c.currency_name}
                    type="button"
                    onClick={() => {
                      setUserPickedCurrency(true);
                      setChartCurrency(c.currency_name);
                    }}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      chartCurrency === c.currency_name
                        ? 'bg-[#132238] text-white'
                        : 'text-slate-600 hover:text-[#132238]'
                    }`}
                  >
                    {c.currency_name}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {filteredChart.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center py-12 text-slate-500 text-sm">
              <PackageCheck className="w-8 h-8 text-slate-300 mb-2" />
              لا توجد مبيعات مسجلة في هذه الفترة بعملة {chartCurrency}
            </div>
          ) : (
            <div className="relative h-52 pt-4 pb-2 border-b border-[#E5E1D8] overflow-x-auto">
              <div className="flex items-end gap-4 h-full min-w-full">
                {filteredChart.map((bar) => {
                  const heightPct = Math.max(14, Math.round((bar.sales / maxChartSales) * 100));
                  return (
                    <div key={bar.label} className="flex-1 min-w-[64px] flex flex-col items-center gap-1.5 h-full">
                      <span className="text-xs font-bold text-[#132238] font-mono-num whitespace-nowrap shrink-0">
                        {formatMoney(bar.sales, bar.currency_symbol)}
                      </span>
                      <div className="flex-1 w-full flex items-end justify-center bg-[#FAF8F3] rounded-t-md px-1">
                        <div
                          className="w-full max-w-[44px] bg-[#C89B3C] hover:bg-[#b88d32] rounded-t-md transition-all"
                          style={{ height: `${heightPct}%` }}
                          title={`${bar.orders} فاتورة`}
                        />
                      </div>
                      <div className="text-center shrink-0">
                        <div className="text-xs text-slate-600 font-mono-num">{bar.label}</div>
                        <div className="text-[10px] text-slate-400 font-mono-num">{bar.orders} فاتورة</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Stock Status (Top Selling + Low Stock Alerts) & Latest Transactions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="space-y-6">
          {/* Top Selling Products Stock Status (SRS Figure 1) */}
          <div className="bg-white border border-[#E5E1D8] rounded-xl p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-[#132238]">حالة المخزون (أعلى مبيعات البازار)</h3>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => onNavigate('best_sellers')}
                  className="text-xs font-semibold text-[#9A7222] hover:underline cursor-pointer"
                >
                  الأكثر مبيعاً
                </button>
                <button
                  onClick={() => onNavigate('inventory')}
                  className="text-xs font-semibold text-[#132238] hover:underline cursor-pointer"
                >
                  المخزون
                </button>
              </div>
            </div>

            {data.top_selling_products.length === 0 ? (
              <p className="text-sm text-slate-500 py-4 text-center">لا توجد أصناف مضافة بعد.</p>
            ) : (
              <div className="divide-y divide-[#F0EDE6]">
                {data.top_selling_products.map((tp) => {
                  const isOut = tp.stock_quantity === 0;
                  const isLow = tp.stock_quantity > 0 && tp.stock_quantity <= tp.low_stock_alert;
                  return (
                    <div key={tp.product_id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[#132238] truncate">{tp.name}</div>
                        <div className="text-xs text-slate-500 font-mono-num">مباع: {tp.sold_quantity} قطعة</div>
                      </div>
                      <div className="text-left shrink-0">
                        <div
                          className={`text-xs font-bold font-mono-num ${
                            isOut ? 'text-red-700' : isLow ? 'text-amber-700' : 'text-emerald-700'
                          }`}
                        >
                          {tp.stock_quantity} قطعة
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {isOut ? 'نفد المخزون' : isLow ? 'منخفض' : 'متوفر'}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Low Stock Alerts */}
          <div className="bg-white border border-[#E5E1D8] rounded-xl p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-[#132238]">تنبيهات انخفاض المخزون</h3>
              <button
                onClick={() => onNavigate('inventory')}
                className="text-xs font-semibold text-[#132238] hover:underline cursor-pointer"
              >
                إدارة المخزون
              </button>
            </div>

            {data.low_stock_products.length === 0 ? (
              <p className="text-sm text-slate-500 py-4 text-center">جميع الأصناف فوق حد التنبيه حالياً.</p>
            ) : (
              <div className="divide-y divide-[#F0EDE6]">
                {data.low_stock_products.slice(0, 6).map((p) => (
                  <div key={p.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#132238] truncate">{p.name}</div>
                      <div className="text-xs text-slate-500 font-mono-num">حد التنبيه: {p.low_stock_alert} قطعة</div>
                    </div>
                    <span className="text-sm font-bold text-red-700 font-mono-num shrink-0">
                      {p.stock_quantity} قطعة
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Latest POS Transactions */}
        <div className="lg:col-span-2 bg-white border border-[#E5E1D8] rounded-xl p-5 overflow-hidden">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-base font-bold text-[#132238]">أحدث المعاملات (نقاط البيع)</h3>
            <button
              onClick={() => onNavigate('invoices')}
              className="text-xs font-semibold text-[#132238] hover:underline cursor-pointer"
            >
              عرض كل الفواتير
            </button>
          </div>

          {data.latest_invoices.length === 0 ? (
            <p className="text-sm text-slate-500 py-8 text-center">لم تُسجل أي فواتير بعد.</p>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-sm text-right">
                  <thead>
                    <tr className="border-b border-[#E5E1D8] text-xs text-slate-500">
                      <th className="py-2.5 px-2 font-semibold">رقم الفاتورة</th>
                      <th className="py-2.5 px-2 font-semibold">الوقت</th>
                      <th className="py-2.5 px-2 font-semibold">البائع</th>
                      <th className="py-2.5 px-2 font-semibold">المنتجات</th>
                      <th className="py-2.5 px-2 font-semibold">العملة</th>
                      <th className="py-2.5 px-2 font-semibold">الإجمالي</th>
                      <th className="py-2.5 px-2 font-semibold">الحالة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EDE6]">
                    {data.latest_invoices.map((inv) => (
                      <tr key={inv.id} className="hover:bg-[#FAF8F3]">
                        <td className="py-2.5 px-2 font-mono-num font-semibold text-[#132238]">
                          #{inv.invoice_number}
                        </td>
                        <td className="py-2.5 px-2 font-mono-num text-slate-600">{formatTimeOnly(inv.created_at)}</td>
                        <td className="py-2.5 px-2 text-[#132238]">{inv.seller_name}</td>
                        <td className="py-2.5 px-2 text-slate-600 max-w-[180px] truncate">
                          {inv.items.map((i) => `${i.product_name_snapshot} (${i.quantity})`).join('، ')}
                        </td>
                        {/* STRICT SRS RULE: Currency column shows ONLY currency name, NO numbers */}
                        <td className="py-2.5 px-2 font-semibold text-[#132238]">{inv.currency_name}</td>
                        {/* STRICT SRS RULE: Price column shows numeric amount + currency symbol */}
                        <td className="py-2.5 px-2 font-mono-num font-bold text-[#132238]">
                          {formatMoney(inv.net_total, inv.currency_symbol)}
                        </td>
                        <td className="py-2.5 px-2 text-xs font-semibold">
                          <span
                            className={
                              inv.status_label === 'مكتملة'
                                ? 'text-emerald-700'
                                : inv.status_label === 'مرتجع جزئي'
                                  ? 'text-amber-700'
                                  : 'text-red-700'
                            }
                          >
                            {inv.status_label}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards */}
              <div className="md:hidden divide-y divide-[#F0EDE6]">
                {data.latest_invoices.map((inv) => (
                  <div key={inv.id} className="py-3 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-mono-num font-bold text-sm text-[#132238]">#{inv.invoice_number}</span>
                      <span
                        className={`font-semibold ${
                          inv.status_label === 'مكتملة'
                            ? 'text-emerald-700'
                            : inv.status_label === 'مرتجع جزئي'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }`}
                      >
                        {inv.status_label}
                      </span>
                    </div>
                    <div className="text-slate-600">
                      {inv.seller_name} · <span className="font-mono-num">{formatTimeOnly(inv.created_at)}</span>
                    </div>
                    <div className="text-slate-600 truncate">
                      {inv.items.map((i) => `${i.product_name_snapshot} (${i.quantity})`).join('، ')}
                    </div>
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-slate-600">العملة: {inv.currency_name}</span>
                      <span className="font-mono-num font-bold text-sm text-[#132238]">
                        {formatMoney(inv.net_total, inv.currency_symbol)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
