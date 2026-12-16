import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FileDown, Printer, RefreshCw, X } from 'lucide-react';
import { apiFetch, formatMoney } from '../api.ts';
import type {
  DailyCommissionReport,
  PublicUser,
  ReportPeriodMode,
  SuperAdminProfitSummary,
} from '../types.ts';
import {
  computeLiveSummary,
  downloadAdminCommissionPdfReport,
  downloadSuperAdminPdfReport,
} from '../utils/pdfReport.ts';
import { printAdminCommissionReport, printSuperAdminReport } from '../utils/reportPrint.ts';
import { ArabicPeriodSelector } from './ArabicPeriodSelector.tsx';

export interface ReportFilterState {
  period: ReportPeriodMode;
  selectedDay: string;
  fromDate: string;
  toDate: string;
  selectedMonth: string;
  selectedYear: string;
  sellerFilter: string;
}

interface ReportPrintModalProps {
  open: boolean;
  user: PublicUser;
  sellersList: PublicUser[];
  initialFilter: ReportFilterState;
  draftRates?: Record<string, string>;
  invoiceSortOrder: 'asc' | 'desc';
  onApplyToView?: (next: ReportFilterState) => void;
  onClose: () => void;
}

export const ReportPrintModal: React.FC<ReportPrintModalProps> = ({
  open,
  user,
  sellersList,
  initialFilter,
  draftRates = {},
  invoiceSortOrder,
  onApplyToView,
  onClose,
}) => {
  const isSuperAdmin = user.role === 'SUPER_ADMIN';

  const [filter, setFilter] = useState<ReportFilterState>(initialFilter);
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState<'print' | 'pdf' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [superSummary, setSuperSummary] = useState<SuperAdminProfitSummary | null>(null);
  const [adminReport, setAdminReport] = useState<DailyCommissionReport | null>(null);

  const wasOpenRef = useRef(false);
  const reqSeqRef = useRef(0);

  // Sync from initialFilter ONLY when modal transitions from closed -> open,
  // so background 2-second polling in App.tsx never resets the modal or cancels requests.
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setFilter(initialFilter);
      setError(null);
      setSuperSummary(null);
      setAdminReport(null);
    }
    wasOpenRef.current = open;
  }, [open, initialFilter]);

  useEffect(() => {
    if (!open) return;

    const controller = new AbortController();
    const mySeq = ++reqSeqRef.current;

    const loadPreview = async () => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        params.set('period', filter.period);
        if (filter.period === 'today') {
          params.set('date', filter.selectedDay);
        } else if (filter.period === 'range') {
          params.set('fromDate', filter.fromDate);
          params.set('toDate', filter.toDate);
        } else if (filter.period === 'month') {
          params.set('month', filter.selectedMonth);
        } else if (filter.period === 'year') {
          params.set('year', filter.selectedYear);
        }
        if (filter.sellerFilter) {
          params.set('sellerId', filter.sellerFilter);
        }

        if (isSuperAdmin) {
          const data = await apiFetch<SuperAdminProfitSummary>(
            `/api/super-admin/profit-summary?${params.toString()}`,
            { signal: controller.signal }
          );
          if (reqSeqRef.current === mySeq) {
            setSuperSummary(data);
          }
        } else {
          const data = await apiFetch<DailyCommissionReport>(
            `/api/reports/commissions?${params.toString()}`,
            { signal: controller.signal }
          );
          if (reqSeqRef.current === mySeq) {
            setAdminReport(data);
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (reqSeqRef.current === mySeq) {
          setError(err instanceof Error ? err.message : 'تعذر جلب بيانات التقرير للفترة المحددة');
        }
      } finally {
        if (reqSeqRef.current === mySeq) {
          setLoading(false);
        }
      }
    };

    void loadPreview();
    return () => {
      controller.abort();
    };
  }, [
    open,
    filter.period,
    filter.selectedDay,
    filter.fromDate,
    filter.toDate,
    filter.selectedMonth,
    filter.selectedYear,
    filter.sellerFilter,
    isSuperAdmin,
    retryNonce,
  ]);

  const liveSuper = useMemo(() => {
    if (!superSummary) return null;
    return computeLiveSummary(superSummary, draftRates);
  }, [superSummary, draftRates]);

  const adminCurrencySummary = useMemo(() => {
    if (!adminReport) return [];
    const map = new Map<
      string,
      { currency_name: string; currency_symbol: string; net_sales: number; commission: number }
    >();
    for (const s of adminReport.sellers) {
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
  }, [adminReport]);

  if (!open) return null;

  const sellerFilterName = filter.sellerFilter
    ? sellersList.find((u) => String(u.id) === filter.sellerFilter)?.name
    : undefined;

  const handlePrintNow = async () => {
    setError(null);
    setActing('print');
    try {
      if (isSuperAdmin && superSummary) {
        await printSuperAdminReport({
          summary: superSummary,
          draftRates,
          ownerName: user.name,
          sellerFilterName,
          invoiceSortOrder,
        });
      } else if (!isSuperAdmin && adminReport) {
        await printAdminCommissionReport({
          report: adminReport,
          ownerName: user.name,
          sellerFilterName,
          invoiceSortOrder,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تشغيل الطباعة');
    } finally {
      setActing(null);
    }
  };

  const handleDownloadPdf = async () => {
    setError(null);
    setActing('pdf');
    try {
      if (isSuperAdmin && superSummary) {
        await downloadSuperAdminPdfReport({
          summary: superSummary,
          draftRates,
          ownerName: user.name,
          sellerFilterName,
          invoiceSortOrder,
        });
      } else if (!isSuperAdmin && adminReport) {
        await downloadAdminCommissionPdfReport({
          report: adminReport,
          ownerName: user.name,
          sellerFilterName,
          invoiceSortOrder,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء ملف PDF');
    } finally {
      setActing(null);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/55 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-2xl bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] overflow-hidden max-h-[92dvh] flex flex-col my-auto">
        {/* Header */}
        <div className="px-5 py-4 bg-[#132238] text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Printer className="w-5 h-5 text-[#E5BD67] shrink-0" />
            <div className="min-w-0">
              <h3 className="text-base font-bold truncate">طباعة وتصدير التقرير حسب التاريخ</h3>
              <p className="text-[11px] text-slate-300 truncate">
                اختر يوماً أو شهراً أو سنة أو فترة محددة ثم راجع الملخص واطبع كفاتورة متكاملة
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-300 hover:text-white p-1 cursor-pointer shrink-0"
            aria-label="إغلاق"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto overscroll-contain">
          <ArabicPeriodSelector
            value={filter}
            onChange={(nextPeriod) => setFilter((prev) => ({ ...prev, ...nextPeriod }))}
          />

          {/* Seller Filter */}
          <div className="bg-[#FAF8F3] border border-[#E5E1D8] rounded-xl p-3">
            <label className="block text-xs font-semibold text-[#132238] mb-1">
              البائع (جميع البائعين أو بائع محدد)
            </label>
            <select
              value={filter.sellerFilter}
              onChange={(e) => setFilter((prev) => ({ ...prev, sellerFilter: e.target.value }))}
              className="w-full px-3 py-2 bg-white border border-[#D8D3C8] rounded-lg text-sm text-[#132238] focus:outline-none focus:border-[#132238]"
            >
              <option value="">جميع البائعين</option>
              {sellersList.map((u) => (
                <option key={u.id} value={String(u.id)}>
                  {u.name}
                </option>
              ))}
            </select>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-2">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setRetryNonce((n) => n + 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-red-300 text-red-700 rounded-md font-bold cursor-pointer shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                إعادة المحاولة
              </button>
            </div>
          )}

          {/* Live Summary Preview */}
          <div className="border border-[#E5E1D8] rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 bg-[#FAF8F3] border-b border-[#E5E1D8] flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-[#132238]">
                معاينة سريعة قبل الطباعة{sellerFilterName ? ` — ${sellerFilterName}` : ''}
              </span>
              <span className="font-mono-num text-slate-600 font-semibold">
                {loading
                  ? 'جاري التحديث...'
                  : isSuperAdmin
                    ? superSummary
                      ? `${superSummary.report_type_label} (${superSummary.period_value})`
                      : '—'
                    : adminReport
                      ? adminReport.period_label || adminReport.date
                      : '—'}
              </span>
            </div>

            {loading ? (
              <div className="p-6 text-center text-xs text-slate-500">جاري جلب بيانات الفترة المحددة...</div>
            ) : isSuperAdmin && liveSuper && superSummary ? (
              <div className="p-4 space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E1D8]">
                    <div className="text-[11px] text-slate-500">الفواتير النشطة</div>
                    <div className="text-sm font-bold font-mono-num text-[#132238]">
                      {liveSuper.totals.total_active_invoices} فاتورة
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E1D8]">
                    <div className="text-[11px] text-slate-500">القطع المباعة</div>
                    <div className="text-sm font-bold font-mono-num text-[#132238]">
                      {liveSuper.totals.total_pieces_sold} قطعة
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E1D8]">
                    <div className="text-[11px] text-slate-500">إجمالي المبيعات (ج.م)</div>
                    <div className="text-sm font-bold font-mono-num text-[#132238]">
                      {formatMoney(liveSuper.totals.total_sales_egp, 'ج.م')}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200">
                    <div className="text-[11px] text-emerald-800">صافي المكسب النهائي</div>
                    <div
                      className={`text-sm font-extrabold font-mono-num ${
                        liveSuper.totals.final_net_profit_egp >= 0 ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {formatMoney(liveSuper.totals.final_net_profit_egp, 'ج.م')}
                    </div>
                  </div>
                </div>

                {liveSuper.currencies.filter((c) => c.net_sales > 0).length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {liveSuper.currencies
                      .filter((c) => c.net_sales > 0)
                      .map((c) => (
                        <div
                          key={c.currency_name}
                          className="px-3 py-1.5 rounded-lg bg-white border border-[#E5E1D8] text-xs font-mono-num"
                        >
                          <span className="font-bold text-[#132238]">{c.currency_name}: </span>
                          <span className="font-bold text-emerald-700">
                            {formatMoney(c.net_sales, c.currency_symbol)}
                          </span>
                        </div>
                      ))}
                  </div>
                ) : (
                  <div className="text-xs text-slate-500 text-center py-2">
                    لا توجد مبيعات مسجلة في هذا التاريخ / الفترة.
                  </div>
                )}

                {!sellerFilterName &&
                  superSummary.supplier_purchases_totals &&
                  superSummary.supplier_purchases_totals.orders_count > 0 && (
                    <div className="px-3 py-2 rounded-lg bg-[#FAF8F3] border border-[#E5E1D8] flex flex-wrap items-center justify-between gap-2 text-xs font-mono-num">
                      <span className="font-bold text-[#132238]">
                        مشتريات الموردين ({superSummary.supplier_purchases_totals.orders_count} توريد):{' '}
                        {formatMoney(superSummary.supplier_purchases_totals.total_cost_egp, 'ج.م')}
                      </span>
                      <span className="text-emerald-700 font-semibold">
                        المسدد: {formatMoney(superSummary.supplier_purchases_totals.total_paid_egp, 'ج.م')}
                      </span>
                    </div>
                  )}
              </div>
            ) : !isSuperAdmin && adminReport ? (
              <div className="p-4 space-y-3">
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E1D8]">
                    <div className="text-[11px] text-slate-500">الفواتير</div>
                    <div className="text-sm font-bold font-mono-num text-[#132238]">
                      {adminReport.invoices.length} فاتورة
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E1D8]">
                    <div className="text-[11px] text-slate-500">القطع المباعة</div>
                    <div className="text-sm font-bold font-mono-num text-[#132238]">
                      {adminReport.sellers.reduce((acc, s) => acc + s.items_sold, 0)} قطعة
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E1D8]">
                    <div className="text-[11px] text-slate-500">الهالك</div>
                    <div className="text-sm font-bold font-mono-num text-red-700">
                      {adminReport.total_damaged_pieces} قطعة
                    </div>
                  </div>
                </div>

                {adminCurrencySummary.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {adminCurrencySummary.map((cs) => (
                      <div
                        key={cs.currency_name}
                        className="px-3 py-1.5 rounded-lg bg-white border border-[#E5E1D8] text-xs font-mono-num"
                      >
                        <span className="font-bold text-[#132238]">{cs.currency_name}: </span>
                        <span className="font-bold text-emerald-700">
                          {formatMoney(cs.net_sales, cs.currency_symbol)}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-slate-500 text-center py-2">
                    لا توجد مبيعات مسجلة في هذا التاريخ / الفترة.
                  </div>
                )}

                {!sellerFilterName &&
                  adminReport.supplier_purchases_totals &&
                  adminReport.supplier_purchases_totals.orders_count > 0 && (
                    <div className="px-3 py-2 rounded-lg bg-[#FAF8F3] border border-[#E5E1D8] flex flex-wrap items-center justify-between gap-2 text-xs font-mono-num">
                      <span className="font-bold text-[#132238]">
                        مشتريات الموردين ({adminReport.supplier_purchases_totals.orders_count}):{' '}
                        {formatMoney(adminReport.supplier_purchases_totals.total_cost_egp, 'ج.م')}
                      </span>
                      <span className="text-emerald-700 font-semibold">
                        المسدد: {formatMoney(adminReport.supplier_purchases_totals.total_paid_egp, 'ج.م')}
                      </span>
                    </div>
                  )}
              </div>
            ) : (
              <div className="p-6 text-center text-xs text-slate-500">
                اختر الفترة أو اضغط إعادة المحاولة لعرض المعاينة.
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 bg-[#FAF8F3] border-t border-[#E5E1D8] flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div>
            {onApplyToView && (
              <button
                type="button"
                onClick={() => {
                  onApplyToView(filter);
                  onClose();
                }}
                className="px-3 py-2 text-xs font-semibold text-[#132238] bg-white border border-[#D8D3C8] hover:border-[#132238] rounded-lg cursor-pointer"
              >
                تطبيق هذا التاريخ على الشاشة
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-slate-600 bg-white border border-[#D8D3C8] rounded-lg cursor-pointer"
            >
              إغلاق
            </button>
            <button
              type="button"
              disabled={loading || acting !== null || (isSuperAdmin ? !superSummary : !adminReport)}
              onClick={handleDownloadPdf}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-white border border-[#132238] text-[#132238] hover:bg-slate-50 text-xs font-bold rounded-lg disabled:opacity-50 cursor-pointer"
            >
              <FileDown className="w-4 h-4" />
              {acting === 'pdf' ? 'جاري التحميل...' : 'تحميل PDF'}
            </button>
            <button
              type="button"
              disabled={loading || acting !== null || (isSuperAdmin ? !superSummary : !adminReport)}
              onClick={handlePrintNow}
              className="inline-flex items-center gap-1.5 px-5 py-2 bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold rounded-lg disabled:opacity-50 cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              {acting === 'print' ? 'جاري الطباعة...' : 'طباعة الآن'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
