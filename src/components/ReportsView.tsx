import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Calendar,
  ChevronLeft,
  ChevronRight,
  FileDown,
  Percent,
  Printer,
  Truck,
  UserCheck,
} from 'lucide-react';
import { apiFetch, formatMoney, formatTimeOnly } from '../api.ts';
import { ReportPrintModal, type ReportFilterState } from './ReportPrintModal.tsx';
import { SuperAdminProfitSettlement } from './SuperAdminProfitSettlement.tsx';
import { getUserRoleDisplay, type DailyCommissionReport, type PublicUser, type ReportPeriodMode } from '../types.ts';
import { downloadAdminCommissionPdfReport } from '../utils/pdfReport.ts';
import { printSupplierOrderInvoice } from '../utils/supplierPrint.ts';

interface ReportsViewProps {
  user: PublicUser;
  users: PublicUser[];
  syncSignal: number;
}

function getIsoDateOffset(baseIso: string, deltaDays: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function getPreviousMonthSameDay(baseIso: string): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const probe = new Date(Date.UTC(y, (m || 1) - 2, 1));
  const lastDay = new Date(Date.UTC(probe.getUTCFullYear(), probe.getUTCMonth() + 1, 0)).getUTCDate();
  const clamped = Math.min(d || 1, lastDay);
  return new Date(Date.UTC(probe.getUTCFullYear(), probe.getUTCMonth(), clamped)).toISOString().slice(0, 10);
}

function getLastMonthStr(todayIso: string): string {
  const [y, m] = todayIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 2, 1));
  return dt.toISOString().slice(0, 7);
}

export const ReportsView: React.FC<ReportsViewProps> = ({ user, users, syncSignal }) => {
  const todayStr = new Date().toISOString().slice(0, 10);
  const currentMonthStr = todayStr.slice(0, 7);
  const currentYearStr = todayStr.slice(0, 4);

  const [period, setPeriod] = useState<ReportPeriodMode>('today');
  const [date, setDate] = useState<string>(todayStr);
  const [fromDate, setFromDate] = useState<string>(`${currentMonthStr}-01`);
  const [toDate, setToDate] = useState<string>(todayStr);
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonthStr);
  const [selectedYear, setSelectedYear] = useState<string>(currentYearStr);
  const [sellerFilter, setSellerFilter] = useState<string>('');
  const [invoiceSortOrder, setInvoiceSortOrder] = useState<'asc' | 'desc'>('asc');

  const [report, setReport] = useState<DailyCommissionReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);

  const [printModalOpen, setPrintModalOpen] = useState(false);
  const [modalDraftRates, setModalDraftRates] = useState<Record<string, string>>({});

  const sellersList = users.filter((u) => u.role === 'SELLER' || u.role === 'ADMIN' || u.role === 'SUPER_ADMIN');
  const selectedSellerName = sellerFilter
    ? sellersList.find((u) => String(u.id) === sellerFilter)?.name
    : undefined;

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ period });
        if (period === 'today') {
          params.set('date', date);
        } else if (period === 'range') {
          params.set('fromDate', fromDate);
          params.set('toDate', toDate);
        } else if (period === 'month') {
          params.set('month', selectedMonth);
        } else if (period === 'year') {
          params.set('year', selectedYear);
        }
        if (sellerFilter) params.set('sellerId', sellerFilter);

        const data = await apiFetch<DailyCommissionReport>(`/api/reports/commissions?${params.toString()}`);
        if (active) setReport(data);
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'تعذر تحميل التقرير');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [period, date, fromDate, toDate, selectedMonth, selectedYear, sellerFilter, syncSignal]);

  const currencySummary = useMemo(() => {
    if (!report) return [];
    const map = new Map<string, { currency_name: string; currency_symbol: string; net_sales: number; commission: number }>();
    for (const s of report.sellers) {
      for (const ct of s.currency_totals) {
        const cur = map.get(ct.currency_name) ?? {
          currency_name: ct.currency_name,
          currency_symbol: ct.currency_symbol,
          net_sales: 0,
          commission: 0,
        };
        cur.net_sales += ct.net_sales;
        cur.commission += ct.commission_amount;
        map.set(ct.currency_name, cur);
      }
    }
    return Array.from(map.values());
  }, [report]);

  const sortedInvoices = useMemo(() => {
    const list = [...(report?.invoices ?? [])];
    list.sort((a, b) =>
      invoiceSortOrder === 'asc'
        ? a.invoice_number - b.invoice_number
        : b.invoice_number - a.invoice_number
    );
    return list;
  }, [report, invoiceSortOrder]);

  const yearOptions: string[] = [];
  const curY = Number(currentYearStr);
  for (let y = curY; y >= curY - 4; y--) {
    yearOptions.push(String(y));
  }

  const periodDisplayLabel =
    report?.period_label ||
    (period === 'today'
      ? `يوم ${date}`
      : period === 'range'
        ? `من ${fromDate} إلى ${toDate}`
        : period === 'month'
          ? `شهر ${selectedMonth}`
          : period === 'year'
            ? `سنة ${selectedYear}`
            : 'كامل الفترات');

  const currentFilterState: ReportFilterState = {
    period,
    selectedDay: date,
    fromDate,
    toDate,
    selectedMonth,
    selectedYear,
    sellerFilter,
  };

  const applyFilterState = (next: ReportFilterState) => {
    setPeriod(next.period);
    setDate(next.selectedDay);
    setFromDate(next.fromDate);
    setToDate(next.toDate);
    setSelectedMonth(next.selectedMonth);
    setSelectedYear(next.selectedYear);
    setSellerFilter(next.sellerFilter);
  };

  const handleDownloadAdminPdf = async () => {
    if (!report) return;
    setExportingPdf(true);
    setError(null);
    try {
      await downloadAdminCommissionPdfReport({
        report,
        ownerName: user.name,
        sellerFilterName: selectedSellerName,
        invoiceSortOrder,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تصدير ملف PDF');
    } finally {
      setExportingPdf(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + Unified Date/Period Controls */}
      <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-[#132238]">التقارير والعمولات والطباعة</h2>
            <p className="text-sm text-slate-600 mt-0.5">
              استعرض واطبع مبيعات أي يوم محدد (مثل يوم معين من الشهر الماضي) أو فترة من تاريخ إلى تاريخ أو شهر أو سنة كاملة.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setModalDraftRates({});
                setPrintModalOpen(true);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Printer className="w-4 h-4 text-[#E5BD67]" />
              طباعة التقرير / اختيار تاريخ
            </button>

            {user.role !== 'SUPER_ADMIN' && (
              <button
                type="button"
                disabled={!report || exportingPdf}
                onClick={handleDownloadAdminPdf}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold rounded-lg transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                <FileDown className="w-4 h-4" />
                {exportingPdf ? 'جاري التصدير...' : 'تحميل PDF'}
              </button>
            )}
          </div>
        </div>

        {/* Period Switcher + Date Inputs + Seller Filter */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#F0EDE6]">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#FAF8F3] border border-[#E5E1D8] rounded-lg">
              {(
                [
                  { id: 'today', label: 'يوم محدد' },
                  { id: 'range', label: 'من - إلى' },
                  { id: 'month', label: 'شهر محدد' },
                  { id: 'year', label: 'سنة' },
                  { id: 'total', label: 'الكلي' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    if (p.id === 'today') {
                      const liveToday = new Date().toISOString().slice(0, 10);
                      setDate(liveToday);
                    }
                    setPeriod(p.id);
                  }}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    period === p.id
                      ? 'bg-[#132238] text-white font-bold'
                      : 'text-slate-600 hover:text-[#132238]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {period === 'today' && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setDate((prev) => getIsoDateOffset(prev, -1))}
                  className="p-1.5 bg-white border border-[#E5E1D8] hover:border-[#132238] rounded-lg text-[#132238] cursor-pointer"
                  title="اليوم السابق"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <div className="flex items-center gap-2 bg-white border border-[#E5E1D8] rounded-lg px-2.5 py-1.5">
                  <Calendar className="w-4 h-4 text-slate-500" />
                  <input
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value || todayStr)}
                    className="text-xs font-mono-num focus:outline-none text-[#132238]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setDate((prev) => getIsoDateOffset(prev, 1))}
                  className="p-1.5 bg-white border border-[#E5E1D8] hover:border-[#132238] rounded-lg text-[#132238] cursor-pointer"
                  title="اليوم التالي"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
              </div>
            )}

            {period === 'range' && (
              <div className="flex flex-wrap items-center gap-2 bg-[#FAF8F3] border border-[#E5E1D8] rounded-lg px-2.5 py-1">
                <span className="text-xs text-slate-600 font-semibold">من</span>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value || todayStr)}
                  className="text-xs font-mono-num bg-white border border-[#D8D3C8] rounded px-2 py-1 text-[#132238] focus:outline-none"
                />
                <span className="text-xs text-slate-600 font-semibold">إلى</span>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value || todayStr)}
                  className="text-xs font-mono-num bg-white border border-[#D8D3C8] rounded px-2 py-1 text-[#132238] focus:outline-none"
                />
              </div>
            )}

            {period === 'month' && (
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value || currentMonthStr)}
                className="bg-white border border-[#E5E1D8] rounded-lg px-3 py-1.5 text-xs font-mono-num text-[#132238] focus:outline-none"
              />
            )}

            {period === 'year' && (
              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(e.target.value)}
                className="bg-white border border-[#E5E1D8] rounded-lg px-3 py-1.5 text-xs font-mono-num text-[#132238] focus:outline-none"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    سنة {y}
                  </option>
                ))}
              </select>
            )}
          </div>

          <select
            value={sellerFilter}
            onChange={(e) => setSellerFilter(e.target.value)}
            className="bg-white border border-[#E5E1D8] rounded-lg px-3 py-2 text-xs text-[#132238] focus:outline-none"
          >
            <option value="">جميع البائعين</option>
            {sellersList.map((u) => {
              const roleName = getUserRoleDisplay(u);
              const hasSalary = u.has_salary ?? u.fixed_salary > 0;
              const hasCommission = u.has_commission ?? (u.role === 'SELLER' && u.commission_rate > 0);
              const payDesc =
                hasSalary && hasCommission
                  ? `راتب ${formatMoney(u.fixed_salary, 'ج.م')} + عمولة ${u.commission_rate}%`
                  : hasSalary
                    ? `راتب ${formatMoney(u.fixed_salary, 'ج.م')}`
                    : hasCommission
                      ? `عمولة ${u.commission_rate}%`
                      : roleName;
              return (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.job_title?.trim() && payDesc !== roleName ? `${roleName} · ${payDesc}` : payDesc})
                </option>
              );
            })}
          </select>
        </div>

        {/* Quick Date Jump Presets */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-slate-500 font-semibold ml-1">وصول سريع:</span>
          <button
            type="button"
            onClick={() => {
              setPeriod('today');
              setDate(todayStr);
            }}
            className="px-2.5 py-1 bg-[#FAF8F3] border border-[#E5E1D8] hover:border-[#132238] rounded-md font-semibold text-[#132238] cursor-pointer"
          >
            اليوم
          </button>
          <button
            type="button"
            onClick={() => {
              setPeriod('today');
              setDate(getIsoDateOffset(todayStr, -1));
            }}
            className="px-2.5 py-1 bg-[#FAF8F3] border border-[#E5E1D8] hover:border-[#132238] rounded-md font-semibold text-[#132238] cursor-pointer"
          >
            أمس
          </button>
          <button
            type="button"
            onClick={() => {
              setPeriod('today');
              setDate((prev) => getPreviousMonthSameDay(prev || todayStr));
            }}
            className="px-2.5 py-1 bg-[#FAF8F3] border border-[#E5E1D8] hover:border-[#132238] rounded-md font-semibold text-[#132238] cursor-pointer"
          >
            نفس اليوم الشهر الماضي
          </button>
          <button
            type="button"
            onClick={() => {
              setPeriod('month');
              setSelectedMonth(currentMonthStr);
            }}
            className="px-2.5 py-1 bg-[#FAF8F3] border border-[#E5E1D8] hover:border-[#132238] rounded-md font-semibold text-[#132238] cursor-pointer"
          >
            الشهر الحالي
          </button>
          <button
            type="button"
            onClick={() => {
              setPeriod('month');
              setSelectedMonth(getLastMonthStr(todayStr));
            }}
            className="px-2.5 py-1 bg-[#FAF8F3] border border-[#E5E1D8] hover:border-[#132238] rounded-md font-semibold text-[#132238] cursor-pointer"
          >
            الشهر الماضي
          </button>
          <button
            type="button"
            onClick={() => {
              setPeriod('range');
              setFromDate(`${currentMonthStr}-01`);
              setToDate(todayStr);
            }}
            className="px-2.5 py-1 bg-[#FAF8F3] border border-[#E5E1D8] hover:border-[#132238] rounded-md font-semibold text-[#132238] cursor-pointer"
          >
            من بداية الشهر ← اليوم
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
          {error}
        </div>
      )}

      {/* Super Admin ONLY: Currency Exchange Conversion + Profit Cycle + Expenses + Print/PDF */}
      {user.role === 'SUPER_ADMIN' && (
        <SuperAdminProfitSettlement
          user={user}
          mode="reports"
          period={period}
          date={date}
          fromDate={fromDate}
          toDate={toDate}
          month={selectedMonth}
          year={selectedYear}
          sellerId={sellerFilter || undefined}
          sellerName={selectedSellerName}
          syncSignal={syncSignal}
          onSelectToday={(todayIso) => {
            setPeriod('today');
            setDate(todayIso);
          }}
          onPeriodStateChange={(next) => {
            setPeriod(next.period);
            setDate(next.date);
            setFromDate(next.fromDate);
            setToDate(next.toDate);
            setSelectedMonth(next.month);
            setSelectedYear(next.year);
          }}
          onOpenPrintModal={(rates) => {
            setModalDraftRates(rates);
            setPrintModalOpen(true);
          }}
        />
      )}

      {/* Independent Currency Period Totals */}
      {currencySummary.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {currencySummary.map((cs) => (
            <div key={cs.currency_name} className="bg-white border border-[#E5E1D8] rounded-xl p-4 flex items-center justify-between gap-3">
              <div>
                <span className="text-xs text-slate-500 block">العملة</span>
                <span className="text-base font-bold text-[#132238]">{cs.currency_name}</span>
              </div>
              <div className="text-left font-mono-num">
                <div className="text-xs text-slate-500">صافي المبيعات</div>
                <div className="text-lg font-bold text-[#132238]">{formatMoney(cs.net_sales, cs.currency_symbol)}</div>
                <div className="text-xs text-emerald-700 font-semibold">
                  إجمالي العمولات: {formatMoney(cs.commission, cs.currency_symbol)}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Commissions Breakdown Per Seller & Independent Currency */}
      <div className="bg-white border border-[#E5E1D8] rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Percent className="w-5 h-5 text-[#C89B3C]" />
          <h3 className="text-base font-bold text-[#132238]">
            ملخص مبيعات وعمولات البائعين ({periodDisplayLabel})
          </h3>
        </div>

        {loading && !report ? (
          <div className="h-24 bg-[#FAF8F3] rounded-lg animate-pulse" />
        ) : !report || report.sellers.length === 0 ? (
          <div className="py-6 text-center text-sm text-slate-500">لا توجد مبيعات مسجلة في هذه الفترة.</div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {report.sellers.map((s) => (
              <div key={s.seller_id} className="p-4 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <UserCheck className="w-4 h-4 text-[#132238]" />
                    <span className="font-bold text-[#132238]">{s.seller_name}</span>
                  </div>
                  <div className="text-xs font-semibold text-slate-600 font-mono-num text-left">
                    <span>
                      {s.fixed_salary > 0
                        ? `راتب شهري: ${formatMoney(s.fixed_salary, 'ج.م')} · `
                        : ''}
                      عمولة: {s.commission_rate}% · {s.invoices_count} فاتورة · {s.items_sold} قطعة
                    </span>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead>
                      <tr className="border-b border-[#E5E1D8] text-slate-500">
                        <th className="py-1.5 px-2">العملة</th>
                        <th className="py-1.5 px-2">صافي المبيعات</th>
                        <th className="py-1.5 px-2">العمولة المستحقة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ECE7DC]">
                      {s.currency_totals.map((ct) => (
                        <tr key={ct.currency_name}>
                          <td className="py-2 px-2 font-semibold text-[#132238]">{ct.currency_name}</td>
                          <td className="py-2 px-2 font-mono-num text-[#132238]">
                            {formatMoney(ct.net_sales, ct.currency_symbol)}
                          </td>
                          <td className="py-2 px-2 font-mono-num font-bold text-emerald-700">
                            {formatMoney(ct.commission_amount, ct.currency_symbol)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Independent Period Damage Section */}
      <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E5E1D8] bg-[#FAF8F3] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-700" />
            <h3 className="text-base font-bold text-[#132238]">
              بند الهالك ({periodDisplayLabel} — بسعر الجملة)
            </h3>
          </div>
          {report && (
            <span className="text-xs font-bold text-red-700 font-mono-num">
              {report.total_damaged_pieces} قطعة · {formatMoney(report.total_damage_cost_egp, 'ج.م')}
            </span>
          )}
        </div>

        {!report || report.damage_logs.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-500">لا توجد قطع هالكة مسجلة في هذه الفترة.</div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm text-right">
                <thead>
                  <tr className="border-b border-[#E5E1D8] text-xs text-slate-600">
                    <th className="py-3 px-4 font-semibold">الصنف</th>
                    <th className="py-3 px-4 font-semibold">الكمية</th>
                    <th className="py-3 px-4 font-semibold">العملة</th>
                    <th className="py-3 px-4 font-semibold">التكلفة (جملة)</th>
                    <th className="py-3 px-4 font-semibold">المُسجِّل</th>
                    <th className="py-3 px-4 font-semibold">السبب</th>
                    <th className="py-3 px-4 font-semibold">التاريخ والوقت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EDE6]">
                  {report.damage_logs.map((d) => (
                    <tr key={d.id} className="hover:bg-[#FAF8F3]">
                      <td className="py-3 px-4 font-semibold text-[#132238]">{d.product_name_snapshot}</td>
                      <td className="py-3 px-4 font-mono-num font-bold text-red-700">{d.quantity}</td>
                      <td className="py-3 px-4">{d.currency_name}</td>
                      <td className="py-3 px-4 font-mono-num font-bold text-red-700">
                        {formatMoney(d.total_wholesale_cost, 'ج.م')}
                      </td>
                      <td className="py-3 px-4 text-slate-700">{d.reporter_name}</td>
                      <td className="py-3 px-4 text-slate-700">{d.reason}</td>
                      <td className="py-3 px-4 font-mono-num text-xs text-slate-500">
                        {period === 'today'
                          ? formatTimeOnly(d.created_at)
                          : `${d.created_at.slice(0, 10)} · ${formatTimeOnly(d.created_at)}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="md:hidden divide-y divide-[#F0EDE6]">
              {report.damage_logs.map((d) => (
                <div key={d.id} className="p-4 space-y-1 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-sm text-[#132238]">{d.product_name_snapshot}</span>
                    <span className="font-mono-num font-bold text-red-700">
                      {formatMoney(d.total_wholesale_cost, 'ج.م')}
                    </span>
                  </div>
                  <div className="text-slate-600">
                    {d.quantity} قطعة · {d.reporter_name} ·{' '}
                    {period === 'today'
                      ? formatTimeOnly(d.created_at)
                      : `${d.created_at.slice(0, 10)} ${formatTimeOnly(d.created_at)}`}
                  </div>
                  <div className="text-slate-700">السبب: {d.reason}</div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Period Supplier Purchases Section (for non-SUPER_ADMIN admins; SUPER_ADMIN sees full financial view above) */}
      {user.role !== 'SUPER_ADMIN' && !sellerFilter && report?.supplier_purchases_totals && (
        <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E5E1D8] bg-[#FAF8F3] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Truck className="w-4 h-4 text-[#C89B3C]" />
              <h3 className="text-base font-bold text-[#132238]">
                مشتريات البضائع من الموردين ({periodDisplayLabel})
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs font-mono-num font-bold">
              <span className="text-[#132238]">
                التكلفة: {formatMoney(report.supplier_purchases_totals.total_cost_egp, 'ج.م')}
              </span>
              <span className="text-emerald-700">
                المسدد: {formatMoney(report.supplier_purchases_totals.total_paid_egp, 'ج.م')}
              </span>
              <span className="text-amber-700">
                المتبقي: {formatMoney(report.supplier_purchases_totals.total_remaining_egp, 'ج.م')}
              </span>
            </div>
          </div>

          {(report.supplier_purchases ?? []).length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500">
              لا توجد مشتريات بضائع مسجلة من الموردين في هذه الفترة.
            </div>
          ) : (
            <>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-sm text-right">
                  <thead>
                    <tr className="border-b border-[#E5E1D8] text-xs text-slate-600">
                      <th className="py-3 px-4 font-semibold">التاريخ</th>
                      <th className="py-3 px-4 font-semibold">المورد</th>
                      <th className="py-3 px-4 font-semibold">الصنف</th>
                      <th className="py-3 px-4 font-semibold">الكمية</th>
                      <th className="py-3 px-4 font-semibold">الإجمالي</th>
                      <th className="py-3 px-4 font-semibold">المسدد</th>
                      <th className="py-3 px-4 font-semibold">المتبقي</th>
                      <th className="py-3 px-4 font-semibold">الحالة</th>
                      <th className="py-3 px-4 font-semibold">فاتورة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EDE6]">
                    {(report.supplier_purchases ?? []).map((sp) => (
                      <tr key={sp.id} className="hover:bg-[#FAF8F3]">
                        <td className="py-3 px-4 font-mono-num text-xs text-slate-600">{sp.order_date}</td>
                        <td className="py-3 px-4 font-semibold text-[#132238]">{sp.supplier_name}</td>
                        <td className="py-3 px-4 text-[#132238]">{sp.item_name}</td>
                        <td className="py-3 px-4 font-mono-num">{sp.quantity}</td>
                        <td className="py-3 px-4 font-mono-num font-bold">{formatMoney(sp.total_cost_egp, 'ج.م')}</td>
                        <td className="py-3 px-4 font-mono-num font-semibold text-emerald-700">
                          {formatMoney(sp.paid_egp, 'ج.م')}
                        </td>
                        <td className={`py-3 px-4 font-mono-num font-bold ${sp.remaining_egp > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                          {formatMoney(sp.remaining_egp, 'ج.م')}
                        </td>
                        <td className="py-3 px-4 text-xs font-semibold">
                          {sp.status === 'RECEIVED' ? 'تم الاستلام' : 'تحت الطلب'}
                        </td>
                        <td className="py-3 px-4">
                          <button
                            type="button"
                            onClick={() => printSupplierOrderInvoice(sp)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#FAF8F3] border border-[#D8D3C8] rounded text-xs font-semibold text-[#132238] cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            طباعة
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="md:hidden divide-y divide-[#F0EDE6]">
                {(report.supplier_purchases ?? []).map((sp) => (
                  <div key={sp.id} className="p-4 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-sm text-[#132238]">{sp.item_name} ({sp.quantity})</span>
                      <span className="font-mono-num font-bold text-[#132238]">
                        {formatMoney(sp.total_cost_egp, 'ج.م')}
                      </span>
                    </div>
                    <div className="text-slate-600">{sp.supplier_name} · {sp.order_date}</div>
                    <div className="flex items-center justify-between font-mono-num">
                      <span className="text-emerald-700">مسدد: {formatMoney(sp.paid_egp, 'ج.م')}</span>
                      <span className={sp.remaining_egp > 0 ? 'text-amber-700 font-bold' : 'text-emerald-700'}>
                        متبقي: {formatMoney(sp.remaining_egp, 'ج.م')}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Period Invoices Table */}
      <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E5E1D8] bg-[#FAF8F3] flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-bold text-[#132238]">
            تفاصيل الفواتير ({periodDisplayLabel})
          </h3>
          <button
            type="button"
            onClick={() => setInvoiceSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
            className="inline-flex items-center gap-1.5 px-3 py-1 bg-white border border-[#D8D3C8] rounded-lg text-xs font-semibold text-[#132238] cursor-pointer"
          >
            <ArrowUpDown className="w-3.5 h-3.5 text-[#C89B3C]" />
            {invoiceSortOrder === 'asc'
              ? 'من الأول للآخر (1001 ← ...)'
              : 'العكس (من الأحدث للأقدم)'}
          </button>
        </div>
        {sortedInvoices.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">لا توجد فواتير في هذه الفترة.</div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm text-right">
                <thead>
                  <tr className="border-b border-[#E5E1D8] text-xs text-slate-600">
                    <th className="py-3 px-4 font-semibold">رقم الفاتورة</th>
                    <th className="py-3 px-4 font-semibold">التاريخ والوقت</th>
                    <th className="py-3 px-4 font-semibold">اسم البائع</th>
                    <th className="py-3 px-4 font-semibold">الأصناف</th>
                    <th className="py-3 px-4 font-semibold">العملة</th>
                    <th className="py-3 px-4 font-semibold">السعر الصافي</th>
                    <th className="py-3 px-4 font-semibold">سبب الاسترجاع</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EDE6]">
                  {sortedInvoices.map((inv) => (
                    <tr key={inv.id} className="hover:bg-[#FAF8F3]">
                      <td className="py-3 px-4 font-mono-num font-bold text-[#132238]">#{inv.invoice_number}</td>
                      <td className="py-3 px-4 font-mono-num text-slate-600">
                        {period === 'today'
                          ? formatTimeOnly(inv.created_at)
                          : `${inv.created_at.slice(0, 10)} · ${formatTimeOnly(inv.created_at)}`}
                      </td>
                      <td className="py-3 px-4 text-[#132238]">{inv.seller_name}</td>
                      <td className="py-3 px-4 text-slate-700">
                        {inv.items.map((i) => `${i.product_name_snapshot} (${i.quantity - i.returned_quantity})`).join('، ')}
                      </td>
                      <td className="py-3 px-4 font-semibold text-[#132238]">{inv.currency_name}</td>
                      <td className="py-3 px-4 font-mono-num font-bold text-[#132238]">
                        {formatMoney(inv.net_total, inv.currency_symbol)}
                      </td>
                      <td className="py-3 px-4 text-xs text-amber-800">
                        {inv.return_reasons.length > 0 ? inv.return_reasons.join(' | ') : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="md:hidden divide-y divide-[#F0EDE6]">
              {sortedInvoices.map((inv) => (
                <div key={inv.id} className="p-4 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono-num font-bold text-sm text-[#132238]">#{inv.invoice_number}</span>
                    <span className="font-mono-num font-bold text-sm text-[#132238]">
                      {formatMoney(inv.net_total, inv.currency_symbol)}
                    </span>
                  </div>
                  <div className="text-slate-600">
                    {inv.seller_name} ·{' '}
                    {period === 'today'
                      ? formatTimeOnly(inv.created_at)
                      : `${inv.created_at.slice(0, 10)} ${formatTimeOnly(inv.created_at)}`}{' '}
                    · العملة: {inv.currency_name}
                  </div>
                  <div className="text-slate-700">
                    {inv.items.map((i) => `${i.product_name_snapshot} (${i.quantity - i.returned_quantity})`).join('، ')}
                  </div>
                  {inv.return_reasons.length > 0 && (
                    <div className="text-amber-800">سبب الاسترجاع: {inv.return_reasons.join(' | ')}</div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Print & Date Picker Modal */}
      <ReportPrintModal
        open={printModalOpen}
        user={user}
        sellersList={sellersList}
        initialFilter={currentFilterState}
        draftRates={modalDraftRates}
        invoiceSortOrder={invoiceSortOrder}
        onApplyToView={applyFilterState}
        onClose={() => setPrintModalOpen(false)}
      />
    </div>
  );
};
