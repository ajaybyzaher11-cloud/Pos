import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowUpDown, Calculator, Check, FileDown, Plus, Printer, Receipt, RefreshCw, Shield, Trash2, Truck, Users, X } from 'lucide-react';
import { apiFetch, formatMoney } from '../api.ts';
import { ArabicPeriodSelector } from './ArabicPeriodSelector.tsx';
import { SmartNumberInput } from './SmartNumberInput.tsx';
import type { BazaarExpense, PublicUser, ReportPeriodMode, SuperAdminProfitSummary } from '../types.ts';
import { computeLiveSummary, downloadSuperAdminPdfReport } from '../utils/pdfReport.ts';
import { printSuperAdminReport } from '../utils/reportPrint.ts';
import { printSupplierOrderInvoice } from '../utils/supplierPrint.ts';

interface SuperAdminProfitSettlementProps {
  user: PublicUser;
  mode: 'stocktaking' | 'reports';
  period?: ReportPeriodMode;
  date?: string;
  fromDate?: string;
  toDate?: string;
  month?: string;
  year?: string;
  sellerId?: string;
  sellerName?: string;
  syncSignal?: number;
  onSelectToday?: (todayIso: string) => void;
  onOpenPrintModal?: (draftRates: Record<string, string>) => void;
  onPeriodStateChange?: (next: {
    period: ReportPeriodMode;
    date: string;
    fromDate: string;
    toDate: string;
    month: string;
    year: string;
  }) => void;
}

const EXPENSE_CATEGORIES = [
  'إيجار المحل',
  'كهرباء ومرافق',
  'صيانة ونظافة',
  'شحن ونقل بضاعة',
  'مستلزمات تشغيل',
  'مصروفات أخرى',
];

const QUICK_EXPENSE_PRESETS: Array<{ title: string; category: string }> = [
  { title: 'إيجار', category: 'إيجار المحل' },
  { title: 'كهرباء', category: 'كهرباء ومرافق' },
  { title: 'نظافة', category: 'صيانة ونظافة' },
  { title: 'شحن بضاعة', category: 'شحن ونقل بضاعة' },
];

interface DraftExpenseItem {
  title: string;
  category: string;
  amount_egp: string;
  notes: string;
}

const createEmptyDraftItem = (): DraftExpenseItem => ({
  title: '',
  category: EXPENSE_CATEGORIES[0],
  amount_egp: '',
  notes: '',
});

export const SuperAdminProfitSettlement: React.FC<SuperAdminProfitSettlementProps> = ({
  user,
  mode,
  period: controlledPeriod,
  date,
  fromDate: controlledFromDate,
  toDate: controlledToDate,
  month: controlledMonth,
  year: controlledYear,
  sellerId,
  sellerName,
  syncSignal = 0,
  onSelectToday,
  onOpenPrintModal,
  onPeriodStateChange,
}) => {
  const todayStr = new Date().toISOString().slice(0, 10);
  const currentMonthStr = todayStr.slice(0, 7);
  const currentYearStr = todayStr.slice(0, 4);

  const [internalPeriod, setInternalPeriod] = useState<ReportPeriodMode>(controlledPeriod ?? 'today');
  const [internalDay, setInternalDay] = useState<string>(date ?? todayStr);
  const [internalFromDate, setInternalFromDate] = useState<string>(controlledFromDate ?? `${currentMonthStr}-01`);
  const [internalToDate, setInternalToDate] = useState<string>(controlledToDate ?? todayStr);
  const [internalMonth, setInternalMonth] = useState<string>(controlledMonth ?? currentMonthStr);
  const [internalYear, setInternalYear] = useState<string>(controlledYear ?? currentYearStr);

  const period = controlledPeriod ?? internalPeriod;
  const selectedDay = date ?? internalDay;
  const fromDate = controlledFromDate ?? internalFromDate;
  const toDate = controlledToDate ?? internalToDate;
  const selectedMonth = controlledMonth ?? internalMonth;
  const selectedYear = controlledYear ?? internalYear;

  const [invoiceSortOrder, setInvoiceSortOrder] = useState<'asc' | 'desc'>('asc');

  const [summary, setSummary] = useState<SuperAdminProfitSummary | null>(null);
  const [draftRates, setDraftRates] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [savingRates, setSavingRates] = useState(false);
  const [generatingPdf, setGeneratingPdf] = useState(false);
  const [printingReport, setPrintingReport] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Grouped Bazaar Operating Expenses state (1 main group title + N sub-items)
  const [expGroupTitle, setExpGroupTitle] = useState('');
  const [expDate, setExpDate] = useState(date ?? todayStr);
  const [expenseDraftItems, setExpenseDraftItems] = useState<DraftExpenseItem[]>([createEmptyDraftItem()]);
  const [savingExpense, setSavingExpense] = useState(false);
  const [deletingExpId, setDeletingExpId] = useState<number | null>(null);
  const [bulkDeletingKey, setBulkDeletingKey] = useState<string | null>(null);
  const [confirmBulkKey, setConfirmBulkKey] = useState<string | null>(null);

  const updatePeriodState = (patch: Partial<{
    period: ReportPeriodMode;
    date: string;
    fromDate: string;
    toDate: string;
    month: string;
    year: string;
  }>) => {
    const next = {
      period: patch.period ?? period,
      date: patch.date ?? selectedDay,
      fromDate: patch.fromDate ?? fromDate,
      toDate: patch.toDate ?? toDate,
      month: patch.month ?? selectedMonth,
      year: patch.year ?? selectedYear,
    };
    setInternalPeriod(next.period);
    setInternalDay(next.date);
    setInternalFromDate(next.fromDate);
    setInternalToDate(next.toDate);
    setInternalMonth(next.month);
    setInternalYear(next.year);
    onPeriodStateChange?.(next);
  };

  useEffect(() => {
    if (period === 'month' && !expDate.startsWith(selectedMonth)) {
      setExpDate(`${selectedMonth}-01`);
    } else if (period === 'today') {
      setExpDate(selectedDay);
    } else if (period === 'range') {
      setExpDate(toDate);
    }
  }, [period, selectedDay, selectedMonth, toDate, expDate]);

  const isSuperAdmin = user.role === 'SUPER_ADMIN';

  const loadSummary = useCallback(async (): Promise<SuperAdminProfitSummary | null> => {
    if (!isSuperAdmin) return null;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('period', period);
      if (period === 'today') {
        params.set('date', selectedDay);
      } else if (period === 'range') {
        params.set('fromDate', fromDate);
        params.set('toDate', toDate);
      } else if (period === 'month') {
        params.set('month', selectedMonth);
      } else if (period === 'year') {
        params.set('year', selectedYear);
      }
      if (mode === 'reports' && sellerId) {
        params.set('sellerId', sellerId);
      }
      const res = await apiFetch<SuperAdminProfitSummary>(`/api/super-admin/profit-summary?${params.toString()}`);
      setSummary(res);
      setDraftRates((prev) => {
        const next: Record<string, string> = {};
        for (const c of res.currencies) {
          if (c.currency_name === 'جنيه مصري') continue;
          if (c.exchange_rate_to_egp !== null && c.exchange_rate_to_egp > 0) {
            next[c.currency_name] = String(c.exchange_rate_to_egp);
          } else if (prev[c.currency_name] !== undefined) {
            next[c.currency_name] = prev[c.currency_name];
          } else {
            next[c.currency_name] = '';
          }
        }
        return next;
      });
      return res;
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'تعذر تحميل ملخص الأرباح',
      });
      return null;
    } finally {
      setLoading(false);
    }
  }, [isSuperAdmin, mode, period, selectedDay, fromDate, toDate, selectedMonth, selectedYear, sellerId]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary, syncSignal]);

  const live = useMemo(() => {
    if (!summary) return null;
    return computeLiveSummary(summary, draftRates);
  }, [summary, draftRates]);

  const sortedInvoiceCommissions = useMemo(() => {
    if (!live) return [];
    const list = [...live.invoiceCommissions];
    list.sort((a, b) =>
      invoiceSortOrder === 'asc'
        ? a.invoice_number - b.invoice_number
        : b.invoice_number - a.invoice_number
    );
    return list;
  }, [live, invoiceSortOrder]);

  const groupedExpenses = useMemo(() => {
    const groups = new Map<string, BazaarExpense[]>();
    for (const ex of summary?.expenses ?? []) {
      const gTitle = ex.group_title?.trim() || 'مصروفات عامة';
      const arr = groups.get(gTitle) ?? [];
      arr.push(ex);
      groups.set(gTitle, arr);
    }
    return Array.from(groups.entries()).map(([groupTitle, items]) => ({
      groupTitle,
      items,
      totalEgp: Number(items.reduce((sum, item) => sum + Number(item.amount_egp || 0), 0).toFixed(2)),
    }));
  }, [summary]);

  if (!isSuperAdmin) return null;

  const handleSaveRates = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!summary) return;
    setFeedback(null);
    setSavingRates(true);
    try {
      const payloadRates = summary.currencies
        .filter((c) => c.currency_name !== 'جنيه مصري')
        .map((c) => ({
          currency_name: c.currency_name,
          rate_to_egp: draftRates[c.currency_name] ? Number(draftRates[c.currency_name]) : 0,
        }));

      await apiFetch('/api/exchange-rates', {
        method: 'PUT',
        body: JSON.stringify({ rates: payloadRates }),
      });
      setFeedback({ type: 'success', text: 'تم حفظ أسعار الصرف وتحديث حساب الأرباح والعمولات بالجنيه المصري' });
      await loadSummary();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر حفظ أسعار الصرف' });
    } finally {
      setSavingRates(false);
    }
  };

  const updateDraftExpenseItem = (idx: number, patch: Partial<DraftExpenseItem>) => {
    setExpenseDraftItems((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, ...patch } : item))
    );
  };

  const applyQuickPreset = (preset: { title: string; category: string }) => {
    setExpenseDraftItems((prev) => {
      const emptyIdx = prev.findIndex((item) => !item.title.trim() && !item.amount_egp.trim());
      if (emptyIdx >= 0) {
        return prev.map((item, i) =>
          i === emptyIdx ? { ...item, title: preset.title, category: preset.category } : item
        );
      }
      return [...prev, { title: preset.title, category: preset.category, amount_egp: '', notes: '' }];
    });
  };

  const saveExpensesGroup = async (shouldPrintAfter: boolean) => {
    setFeedback(null);
    const cleanedItems = expenseDraftItems
      .filter((it) => it.title.trim() || it.amount_egp.trim())
      .map((it) => ({
        title: it.title.trim(),
        category: it.category.trim() || EXPENSE_CATEGORIES[0],
        amount_egp: Number(it.amount_egp),
        notes: it.notes.trim(),
      }));

    if (!expGroupTitle.trim()) {
      setFeedback({ type: 'error', text: 'يرجى كتابة المسمى الرئيسي للمصاريف (مثل: مصاريف شهر 12)' });
      return;
    }
    if (cleanedItems.length === 0) {
      setFeedback({ type: 'error', text: 'أضف بنداً واحداً على الأقل تحت المسمى الرئيسي' });
      return;
    }
    for (const item of cleanedItems) {
      if (!item.title || !Number.isFinite(item.amount_egp) || item.amount_egp <= 0) {
        setFeedback({ type: 'error', text: 'تأكد من كتابة اسم كل بند وقيمته الصحيحة بالجنيه المصري' });
        return;
      }
    }

    setSavingExpense(true);
    try {
      await apiFetch('/api/super-admin/expenses', {
        method: 'POST',
        body: JSON.stringify({
          group_title: expGroupTitle.trim(),
          expense_date: expDate,
          items: cleanedItems,
        }),
      });
      const savedGroupTitle = expGroupTitle.trim();
      setExpenseDraftItems([createEmptyDraftItem()]);
      setExpGroupTitle('');
      setFeedback({
        type: 'success',
        text: `تم حفظ ${cleanedItems.length} بند تحت "${savedGroupTitle}" وخصمها من صافي المكسب`,
      });
      const freshSummary = await loadSummary();
      if (shouldPrintAfter && freshSummary) {
        setPrintingReport(true);
        try {
          await printSuperAdminReport({
            summary: freshSummary,
            draftRates,
            ownerName: user.name,
            sellerFilterName: sellerName,
            invoiceSortOrder,
          });
        } finally {
          setPrintingReport(false);
        }
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر حفظ المصاريف' });
    } finally {
      setSavingExpense(false);
    }
  };

  const handleAddExpensesGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveExpensesGroup(true);
  };

  const handleDeleteExpense = async (id: number) => {
    setFeedback(null);
    setDeletingExpId(id);
    try {
      await apiFetch(`/api/super-admin/expenses/${id}`, { method: 'DELETE' });
      setFeedback({ type: 'success', text: 'تم حذف البند وتحديث صافي المكسب' });
      await loadSummary();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر حذف المصروف' });
    } finally {
      setDeletingExpId(null);
    }
  };

  const handleBulkDeleteExpenses = async (ids: number[], label: string, key: string) => {
    if (ids.length === 0) return;
    setFeedback(null);
    setBulkDeletingKey(key);
    try {
      await apiFetch('/api/super-admin/expenses/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      setConfirmBulkKey(null);
      setFeedback({ type: 'success', text: `تم مسح ${ids.length} بند (${label}) وتحديث صافي المكسب` });
      await loadSummary();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر مسح البنود المحددة' });
    } finally {
      setBulkDeletingKey(null);
    }
  };

  const handleDownloadPdf = async () => {
    if (!summary) return;
    setFeedback(null);
    setGeneratingPdf(true);
    try {
      await downloadSuperAdminPdfReport({
        summary,
        draftRates,
        ownerName: user.name,
        sellerFilterName: sellerName,
        invoiceSortOrder,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر إنشاء ملف PDF' });
    } finally {
      setGeneratingPdf(false);
    }
  };

  const handlePrintNowDirect = async () => {
    if (!summary) return;
    setFeedback(null);
    setPrintingReport(true);
    try {
      await printSuperAdminReport({
        summary,
        draftRates,
        ownerName: user.name,
        sellerFilterName: sellerName,
        invoiceSortOrder,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر طباعة التقرير' });
    } finally {
      setPrintingReport(false);
    }
  };

  const handlePrintDirect = async () => {
    if (onOpenPrintModal) {
      onOpenPrintModal(draftRates);
      return;
    }
    await handlePrintNowDirect();
  };

  // Only show currencies that had actual sales (never force EGP first or show 0 EGP rows!)
  const activeCurrencies =
    live?.currencies.filter(
      (c) => c.net_sales > 0 || c.pieces_sold > 0 || c.pieces_returned > 0
    ) ?? [];
  const foreignCurrencies = activeCurrencies.filter((c) => c.currency_name !== 'جنيه مصري');

  return (
    <section className="bg-white border border-[#C89B3C]/60 rounded-xl overflow-hidden">
      {/* Header */}
      <div className="bg-[#132238] text-white px-5 py-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#C89B3C]/20 border border-[#C89B3C]/40 flex items-center justify-center text-[#E5BD67] shrink-0">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold">
                التقرير المالي وتصريف العملات والمصاريف — خاص بصاحب البازار
              </h3>
              <p className="text-xs text-slate-300 mt-0.5">
                {summary
                  ? `نوع التقرير: ${summary.report_type_label} (${summary.period_value})${sellerName ? ` · البائع: ${sellerName}` : ''}`
                  : 'جاري تحميل البيانات...'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onOpenPrintModal && (
              <button
                type="button"
                disabled={printingReport}
                onClick={handlePrintDirect}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white text-[#132238] hover:bg-slate-100 text-xs font-bold rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Printer className="w-4 h-4 text-[#C89B3C]" />
                طباعة حسب التاريخ
              </button>
            )}

            <button
              type="button"
              disabled={!summary || printingReport}
              onClick={handlePrintNowDirect}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white/15 border border-white/25 text-white hover:bg-white/20 text-xs font-bold rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Printer className="w-4 h-4 text-[#E5BD67]" />
              {printingReport ? 'جاري التجهيز...' : 'طباعة مباشرة'}
            </button>

            <button
              type="button"
              disabled={!summary || generatingPdf}
              onClick={handleDownloadPdf}
              className="inline-flex items-center gap-2 px-4 py-2 bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileDown className="w-4 h-4" />
              {generatingPdf ? 'جاري تجهيز التقرير...' : 'تحميل التقرير المالي (PDF)'}
            </button>
          </div>
        </div>
      </div>

      {mode === 'stocktaking' && (
        <div className="p-4 bg-[#FAF8F3] border-b border-[#E5E1D8]">
          <ArabicPeriodSelector
            compact
            value={{
              period,
              selectedDay,
              fromDate,
              toDate,
              selectedMonth,
              selectedYear,
            }}
            onChange={(next) => {
              if (next.period === 'today' && period !== 'today') {
                onSelectToday?.(next.selectedDay);
              }
              updatePeriodState({
                period: next.period,
                date: next.selectedDay,
                fromDate: next.fromDate,
                toDate: next.toDate,
                month: next.selectedMonth,
                year: next.selectedYear,
              });
            }}
          />
        </div>
      )}

      {loading && !summary ? (
        <div className="p-6 text-center text-sm text-slate-500">جاري حساب بيانات التقرير والأرباح...</div>
      ) : !summary || !live ? (
        <div className="p-6 text-center space-y-3">
          {feedback && (
            <div className="max-w-md mx-auto px-4 py-2.5 rounded-lg text-xs font-medium bg-red-50 border border-red-200 text-red-700">
              {feedback.text}
            </div>
          )}
          <div className="text-sm text-slate-500">تعذر تحميل ملخص الأرباح لهذه الفترة.</div>
          <button
            type="button"
            onClick={() => void loadSummary()}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#132238] text-white text-xs font-bold rounded-lg cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            إعادة المحاولة
          </button>
        </div>
      ) : (
        <div className="p-5 space-y-6">
          {feedback && (
            <div
              className={`px-4 py-2.5 rounded-lg text-xs font-medium border ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              {feedback.text}
            </div>
          )}

          {/* Exchange Rate Inputs & Currency Conversion Table */}
          <form onSubmit={handleSaveRates} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Calculator className="w-4 h-4 text-[#C89B3C]" />
                <h4 className="text-sm font-bold text-[#132238]">
                  تفصيل المبيعات حسب عملة البيع الفعلية وسعر الصرف
                </h4>
              </div>
              {foreignCurrencies.length > 0 && (
                <button
                  type="submit"
                  disabled={savingRates}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Check className="w-3.5 h-3.5" />
                  {savingRates ? 'جاري الحفظ...' : 'حفظ أسعار الصرف'}
                </button>
              )}
            </div>

            {foreignCurrencies.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {foreignCurrencies.map((fc) => (
                  <div
                    key={fc.currency_name}
                    className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8] space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <span className="text-[11px] text-slate-500 block">العملة</span>
                        <span className="text-sm font-bold text-[#132238]">{fc.currency_name}</span>
                      </div>
                      <div className="text-left font-mono-num">
                        <span className="text-[11px] text-slate-500 block">صافي المبيعات</span>
                        <span className="text-sm font-bold text-[#132238]">
                          {formatMoney(fc.net_sales, fc.currency_symbol)}
                        </span>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        سعر الصرف إلى الجنيه المصري (ج.م)
                      </label>
                      <SmartNumberInput
                        min="0"
                        step="any"
                        value={draftRates[fc.currency_name] ?? ''}
                        onValueChange={(val) =>
                          setDraftRates((prev) => ({ ...prev, [fc.currency_name]: val }))
                        }
                        placeholder="مثال: 50.5"
                        className="w-full px-3 py-2 bg-white border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num text-[#132238] focus:outline-none focus:border-[#132238]"
                      />
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-[#E5E1D8] text-xs">
                      <span className="text-slate-600">إجمالي المبيعات بالجنيه:</span>
                      <span
                        className={`font-mono-num font-bold ${
                          fc.effective_sales_egp !== null ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        {fc.effective_sales_egp !== null
                          ? formatMoney(fc.effective_sales_egp, 'ج.م')
                          : 'أدخل سعر الصرف'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {activeCurrencies.length === 0 ? (
              <div className="p-5 text-center text-xs text-slate-500 bg-[#FAF8F3] border border-[#E5E1D8] rounded-xl">
                لا توجد مبيعات مسجلة في هذه الفترة حتى الآن.
              </div>
            ) : (
              <div className="hidden md:block overflow-x-auto border border-[#E5E1D8] rounded-xl">
                <table className="w-full text-xs text-right">
                  <thead>
                    <tr className="bg-[#FAF8F3] border-b border-[#E5E1D8] text-slate-600">
                      <th className="py-2.5 px-3 font-semibold">العملة</th>
                      <th className="py-2.5 px-3 font-semibold">القطع المباعة</th>
                      <th className="py-2.5 px-3 font-semibold">صافي المبيعات بالعملة</th>
                      <th className="py-2.5 px-3 font-semibold">سعر الصرف</th>
                      <th className="py-2.5 px-3 font-semibold">المبيعات بالجنيه (ج.م)</th>
                      <th className="py-2.5 px-3 font-semibold">تكلفة الجملة (ج.م)</th>
                      <th className="py-2.5 px-3 font-semibold">الربح قبل الهالك (ج.م)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EDE6]">
                    {activeCurrencies.map((c) => (
                      <tr key={c.currency_name} className="hover:bg-[#FAF8F3]/60">
                        <td className="py-2.5 px-3 font-bold text-[#132238]">{c.currency_name}</td>
                        <td className="py-2.5 px-3 font-mono-num">{c.pieces_sold} قطعة</td>
                        <td className="py-2.5 px-3 font-mono-num font-semibold text-[#132238]">
                          {formatMoney(c.net_sales, c.currency_symbol)}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-600">
                          {c.currency_name === 'جنيه مصري'
                            ? 'العملة المحلية'
                            : c.effective_rate
                              ? formatMoney(c.effective_rate, 'ج.م')
                              : '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num font-bold text-[#132238]">
                          {c.effective_sales_egp !== null ? (
                            formatMoney(c.effective_sales_egp, 'ج.م')
                          ) : (
                            <span className="text-amber-700 font-normal">بانتظار سعر الصرف</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-700">
                          {formatMoney(c.wholesale_cost_egp, 'ج.م')}
                        </td>
                        <td
                          className={`py-2.5 px-3 font-mono-num font-bold ${
                            c.effective_profit_before_damage_egp === null
                              ? 'text-slate-400'
                              : c.effective_profit_before_damage_egp < 0
                                ? 'text-red-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          {c.effective_profit_before_damage_egp !== null
                            ? formatMoney(c.effective_profit_before_damage_egp, 'ج.م')
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </form>

          {live.missingCurrencies.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 text-amber-800 px-4 py-2.5 rounded-lg text-xs">
              ملاحظة: توجد مبيعات بعملة <strong>{live.missingCurrencies.join('، ')}</strong> لم يُحدد سعر صرفها بعد، ولن تُحتسب في صافي المكسب بالجنيه حتى إدخال سعر الصرف.
            </div>
          )}

          {/* Complete EGP Profit Cycle ("دورة المكسب بالجنيه") */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            <div className="lg:col-span-4 grid grid-cols-2 gap-3">
              <div className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8]">
                <div className="text-xs text-slate-500">القطع المباعة (الصافية)</div>
                <div className="text-lg font-bold text-[#132238] font-mono-num mt-1">
                  {live.totals.total_pieces_sold} قطعة
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8]">
                <div className="text-xs text-slate-500">الفواتير النشطة</div>
                <div className="text-lg font-bold text-[#132238] font-mono-num mt-1">
                  {live.totals.total_active_invoices} فاتورة
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8]">
                <div className="text-xs text-slate-500">القطع المرتجعة</div>
                <div className="text-lg font-bold text-amber-700 font-mono-num mt-1">
                  {live.totals.total_pieces_returned} قطعة
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8]">
                <div className="text-xs text-slate-500">القطع الهالكة</div>
                <div className="text-lg font-bold text-red-700 font-mono-num mt-1">
                  {live.totals.total_damaged_pieces} قطعة
                </div>
              </div>
            </div>

            <div className="lg:col-span-8 border border-[#E5E1D8] rounded-xl overflow-hidden divide-y divide-[#F0EDE6] text-sm">
              <div className="px-4 py-2.5 bg-[#FAF8F3] flex items-center justify-between">
                <span className="font-bold text-[#132238]">دورة المكسب النهائي بالجنيه المصري</span>
                <span className="text-xs text-slate-600 font-semibold">
                  {summary.report_type_label} ({summary.period_value})
                </span>
              </div>

              <div className="px-4 py-2.5 flex items-center justify-between">
                <span className="text-slate-700">(+) إجمالي المبيعات بالجنيه</span>
                <span className="font-mono-num font-bold text-[#132238]">
                  {formatMoney(live.totals.total_sales_egp, 'ج.م')}
                </span>
              </div>

              <div className="px-4 py-2.5 flex items-center justify-between bg-[#FAF8F3]/50">
                <span className="text-slate-700">(-) تكلفة البضاعة المباعة بسعر الجملة</span>
                <span className="font-mono-num font-bold text-amber-700">
                  - {formatMoney(live.totals.covered_wholesale_cost_egp, 'ج.م')}
                </span>
              </div>

              <div className="px-4 py-2.5 flex items-center justify-between">
                <span className="font-semibold text-[#132238]">(=) مجمل ربح المبيعات قبل الهالك والعمولات والمصاريف</span>
                <span className="font-mono-num font-bold text-[#132238]">
                  {formatMoney(live.totals.gross_profit_before_damage_egp, 'ج.م')}
                </span>
              </div>

              <div className="px-4 py-2.5 flex items-center justify-between bg-red-50/40">
                <span className="text-red-800">(-) خصم إجمالي الهالك بسعر الجملة</span>
                <span className="font-mono-num font-bold text-red-700">
                  - {formatMoney(live.totals.total_damage_cost_egp, 'ج.م')}
                </span>
              </div>

              <div className="px-4 py-2.5 flex items-center justify-between bg-[#FAF8F3]/50">
                <span className="text-slate-700">(-) عمولات البائعين بالجنيه (ج.م)</span>
                <span className="font-mono-num font-bold text-amber-700">
                  - {formatMoney(live.totals.total_commissions_egp, 'ج.م')}
                </span>
              </div>

              {(summary.period === 'month' || live.totals.total_salaries_egp > 0 || live.sellerPayouts.some((s) => s.fixed_salary > 0)) && (
                <div className="px-4 py-2.5 flex items-center justify-between">
                  <span className="text-slate-700">
                    (-) رواتب البائعين الثابتة الشهرية (ج.م)
                    {summary.period !== 'month' && live.totals.total_salaries_egp === 0 && (
                      <span className="text-[11px] text-slate-500 mr-1.5">
                        (تُخصم شهرياً في التقرير الشهري)
                      </span>
                    )}
                  </span>
                  <span className="font-mono-num font-bold text-amber-700">
                    - {formatMoney(live.totals.total_salaries_egp, 'ج.م')}
                  </span>
                </div>
              )}

              <div className="px-4 py-2.5 flex items-center justify-between bg-red-50/40">
                <span className="text-red-800">(-) مصاريف وفواتير المحل التشغيلية (إيجار، كهرباء، إلخ)</span>
                <span className="font-mono-num font-bold text-red-700">
                  - {formatMoney(live.totals.total_expenses_egp, 'ج.م')}
                </span>
              </div>

              {!sellerId && (
                <div className="px-4 py-2.5 flex items-center justify-between bg-[#FAF8F3]/60">
                  <span className="text-red-800">
                    (-) مشتريات البضائع المسددة للموردين والتجار ({summary.supplier_purchases_totals?.orders_count ?? 0} توريد)
                  </span>
                  <span className="font-mono-num font-bold text-red-700">
                    - {formatMoney(live.totals.total_supplier_paid_egp, 'ج.م')}
                  </span>
                </div>
              )}

              <div className="px-4 py-3 flex items-center justify-between bg-emerald-50/70">
                <span className="font-bold text-[#132238]">(=) صافي المكسب النهائي بالجنيه المصري (ج.م)</span>
                <span
                  className={`font-mono-num text-lg font-extrabold ${
                    live.totals.final_net_profit_egp >= 0 ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {formatMoney(live.totals.final_net_profit_egp, 'ج.م')}
                </span>
              </div>
            </div>
          </div>

          {/* Supplier Goods Purchases & Payments (Stock Inflow / Cash Outflow) */}
          {!sellerId && summary.supplier_purchases_totals && (
            <div className="border border-[#E5E1D8] rounded-xl overflow-hidden">
              <div className="px-4 py-3 bg-[#FAF8F3] border-b border-[#E5E1D8] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Truck className="w-4 h-4 text-[#C89B3C]" />
                  <h4 className="text-sm font-bold text-[#132238]">
                    مشتريات البضائع والتوريدات من الموردين ({summary.period_value})
                  </h4>
                </div>
                <span className="text-xs font-mono-num font-bold text-[#132238]">
                  {summary.supplier_purchases_totals.orders_count} طلب توريد · المسدد:{' '}
                  <span className="text-emerald-700">
                    {formatMoney(summary.supplier_purchases_totals.total_paid_egp, 'ج.م')}
                  </span>
                </span>
              </div>

              <div className="p-4 space-y-4">
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="p-3 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8]">
                    <div className="text-[11px] text-slate-500">عدد التوريدات / القطع</div>
                    <div className="text-sm font-bold font-mono-num text-[#132238] mt-1">
                      {summary.supplier_purchases_totals.orders_count} فاتورة · {summary.supplier_purchases_totals.total_pieces} قطعة
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8]">
                    <div className="text-[11px] text-slate-500">إجمالي تكلفة البضائع المشتراة</div>
                    <div className="text-sm font-bold font-mono-num text-[#132238] mt-1">
                      {formatMoney(summary.supplier_purchases_totals.total_cost_egp, 'ج.م')}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200">
                    <div className="text-[11px] text-emerald-800">المسدد فعلياً للتجار</div>
                    <div className="text-sm font-bold font-mono-num text-emerald-700 mt-1">
                      {formatMoney(summary.supplier_purchases_totals.total_paid_egp, 'ج.م')}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200">
                    <div className="text-[11px] text-amber-900">المتبقي الآجل للموردين</div>
                    <div className="text-sm font-bold font-mono-num text-amber-800 mt-1">
                      {formatMoney(summary.supplier_purchases_totals.total_remaining_egp, 'ج.م')}
                    </div>
                  </div>
                </div>

                <div className="px-3.5 py-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E1D8] flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-slate-600">
                    حركة السيولة النقدية في الفترة (المبيعات بالجنيه - المصاريف والرواتب والعمولات - المسدد للتجار):
                  </span>
                  <span
                    className={`font-mono-num font-extrabold text-sm ${
                      live.totals.total_sales_egp -
                        live.totals.total_expenses_egp -
                        live.totals.total_commissions_egp -
                        live.totals.total_salaries_egp -
                        summary.supplier_purchases_totals.total_paid_egp >=
                      0
                        ? 'text-emerald-700'
                        : 'text-amber-700'
                    }`}
                  >
                    {formatMoney(
                      live.totals.total_sales_egp -
                        live.totals.total_expenses_egp -
                        live.totals.total_commissions_egp -
                        live.totals.total_salaries_egp -
                        summary.supplier_purchases_totals.total_paid_egp,
                      'ج.م'
                    )}
                  </span>
                </div>

                {(summary.supplier_purchases ?? []).length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-500 bg-[#FAF8F3] rounded-lg">
                    لا توجد مشتريات بضائع من الموردين مسجلة في هذه الفترة.
                  </div>
                ) : (
                  <>
                    <div className="hidden md:block overflow-x-auto border border-[#E5E1D8] rounded-xl">
                      <table className="w-full text-xs text-right">
                        <thead>
                          <tr className="border-b border-[#E5E1D8] text-slate-600 bg-[#FAF8F3]">
                            <th className="py-2.5 px-3 font-semibold">التاريخ</th>
                            <th className="py-2.5 px-3 font-semibold">المورد</th>
                            <th className="py-2.5 px-3 font-semibold">الصنف</th>
                            <th className="py-2.5 px-3 font-semibold">الكمية</th>
                            <th className="py-2.5 px-3 font-semibold">التكلفة</th>
                            <th className="py-2.5 px-3 font-semibold">المسدد</th>
                            <th className="py-2.5 px-3 font-semibold">المتبقي</th>
                            <th className="py-2.5 px-3 font-semibold">الحالة</th>
                            <th className="py-2.5 px-3 font-semibold">طباعة</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F0EDE6]">
                          {(summary.supplier_purchases ?? []).map((sp) => (
                            <tr key={sp.id} className="hover:bg-[#FAF8F3]/60">
                              <td className="py-2.5 px-3 font-mono-num text-slate-600">{sp.order_date}</td>
                              <td className="py-2.5 px-3 font-bold text-[#132238]">{sp.supplier_name}</td>
                              <td className="py-2.5 px-3 font-semibold text-[#132238]">{sp.item_name}</td>
                              <td className="py-2.5 px-3 font-mono-num">{sp.quantity}</td>
                              <td className="py-2.5 px-3 font-mono-num font-bold text-[#132238]">
                                {formatMoney(sp.total_cost_egp, 'ج.م')}
                              </td>
                              <td className="py-2.5 px-3 font-mono-num font-semibold text-emerald-700">
                                {formatMoney(sp.paid_egp, 'ج.م')}
                              </td>
                              <td
                                className={`py-2.5 px-3 font-mono-num font-bold ${
                                  sp.remaining_egp > 0 ? 'text-amber-700' : 'text-emerald-700'
                                }`}
                              >
                                {formatMoney(sp.remaining_egp, 'ج.م')}
                              </td>
                              <td className="py-2.5 px-3 font-semibold">
                                {sp.status === 'RECEIVED' ? (
                                  <span className="text-emerald-700">تم الاستلام</span>
                                ) : (
                                  <span className="text-amber-700">تحت الطلب</span>
                                )}
                              </td>
                              <td className="py-2.5 px-3">
                                <button
                                  type="button"
                                  onClick={() => printSupplierOrderInvoice(sp)}
                                  className="inline-flex items-center gap-1 px-2 py-1 bg-[#FAF8F3] border border-[#D8D3C8] rounded text-[11px] font-semibold text-[#132238] cursor-pointer"
                                >
                                  <Printer className="w-3 h-3" />
                                  فاتورة
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="md:hidden divide-y divide-[#F0EDE6] border border-[#E5E1D8] rounded-xl">
                      {(summary.supplier_purchases ?? []).map((sp) => (
                        <div key={sp.id} className="p-3 space-y-1.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-[#132238]">
                              {sp.item_name} ({sp.quantity})
                            </span>
                            <span className="font-mono-num font-bold text-[#132238]">
                              {formatMoney(sp.total_cost_egp, 'ج.م')}
                            </span>
                          </div>
                          <div className="text-slate-600 flex flex-wrap items-center justify-between gap-2">
                            <span>
                              {sp.supplier_name} · {sp.order_date}
                            </span>
                            <span className={sp.status === 'RECEIVED' ? 'text-emerald-700 font-bold' : 'text-amber-700 font-bold'}>
                              {sp.status === 'RECEIVED' ? 'مستلمة' : 'تحت الطلب'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 font-mono-num">
                            <span className="text-emerald-700 font-semibold">مدفوع: {formatMoney(sp.paid_egp, 'ج.م')}</span>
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
            </div>
          )}

          {/* Seller Payouts Summary (Fixed Salary + Commission) */}
          {live.sellerPayouts.length > 0 && (
            <div className="border border-[#E5E1D8] rounded-xl overflow-hidden">
              <div className="px-4 py-3 bg-[#FAF8F3] border-b border-[#E5E1D8] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-[#C89B3C]" />
                  <h4 className="text-sm font-bold text-[#132238]">
                    مستحقات البائعين (الراتب الثابت + النسبة بالجنيه)
                  </h4>
                </div>
                <span className="text-xs font-mono-num font-bold text-[#132238]">
                  رواتب مخصومة في الفترة: {formatMoney(live.totals.total_salaries_egp, 'ج.م')} · عمولات:{' '}
                  {formatMoney(live.totals.total_commissions_egp, 'ج.م')}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead>
                    <tr className="border-b border-[#E5E1D8] text-slate-600 bg-white">
                      <th className="py-2.5 px-3 font-semibold">اسم البائع</th>
                      <th className="py-2.5 px-3 font-semibold">الراتب الثابت (ج.م)</th>
                      <th className="py-2.5 px-3 font-semibold">نسبة العمولة</th>
                      <th className="py-2.5 px-3 font-semibold">العمولة بالجنيه (ج.م)</th>
                      <th className="py-2.5 px-3 font-semibold">إجمالي المستحق في الفترة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EDE6]">
                    {live.sellerPayouts.map((sp) => (
                      <tr key={sp.seller_id} className="hover:bg-[#FAF8F3]/60">
                        <td className="py-2.5 px-3 font-bold text-[#132238]">{sp.seller_name}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-700">
                          {sp.fixed_salary > 0 ? (
                            <>
                              {formatMoney(sp.fixed_salary, 'ج.م')}
                              {summary.period !== 'month' && (
                                <span className="text-[10px] text-slate-500 mr-1">(راتب شهري)</span>
                              )}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-700">{sp.commission_rate}%</td>
                        <td className="py-2.5 px-3 font-mono-num font-semibold text-[#132238]">
                          {sp.commission_egp !== null ? (
                            formatMoney(sp.commission_egp, 'ج.م')
                          ) : (
                            <span className="text-amber-700 font-normal">بانتظار سعر الصرف</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num font-bold text-emerald-700">
                          {sp.total_due_egp !== null ? formatMoney(sp.total_due_egp, 'ج.م') : 'بانتظار سعر الصرف'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Seller Commissions Per Invoice Table (Sorted with Toggle) */}
          <div className="border border-[#E5E1D8] rounded-xl overflow-hidden">
            <div className="px-4 py-3 bg-[#FAF8F3] border-b border-[#E5E1D8] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-[#C89B3C]" />
                <h4 className="text-sm font-bold text-[#132238]">
                  تفاصيل عمولات البائعين حسب الفاتورة وسعر العمولة بالجنيه (ج.م)
                </h4>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setInvoiceSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-[#D8D3C8] rounded-md text-[11px] font-semibold text-[#132238] cursor-pointer"
                >
                  <ArrowUpDown className="w-3.5 h-3.5 text-[#C89B3C]" />
                  {invoiceSortOrder === 'asc'
                    ? 'من الأول للآخر (1001 ← ...)'
                    : 'العكس (من الأحدث للأقدم)'}
                </button>
                <span className="text-xs font-mono-num font-bold text-emerald-700">
                  إجمالي العمولات: {formatMoney(live.totals.total_commissions_egp, 'ج.م')}
                </span>
              </div>
            </div>

            {sortedInvoiceCommissions.length === 0 ? (
              <div className="p-5 text-center text-xs text-slate-500">لا توجد فواتير مسجلة في هذه الفترة.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead>
                    <tr className="border-b border-[#E5E1D8] text-slate-600 bg-white">
                      <th className="py-2.5 px-3 font-semibold">رقم الفاتورة</th>
                      <th className="py-2.5 px-3 font-semibold">اسم البائع</th>
                      <th className="py-2.5 px-3 font-semibold">نسبة العمولة</th>
                      <th className="py-2.5 px-3 font-semibold">العملة</th>
                      <th className="py-2.5 px-3 font-semibold">صافي الفاتورة</th>
                      <th className="py-2.5 px-3 font-semibold">العمولة بالعملة</th>
                      <th className="py-2.5 px-3 font-semibold">سعر العمولة بالجنيه (ج.م)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EDE6]">
                    {sortedInvoiceCommissions.map((ic) => (
                      <tr key={ic.invoice_id} className="hover:bg-[#FAF8F3]/60">
                        <td className="py-2.5 px-3 font-mono-num font-bold text-[#132238]">#{ic.invoice_number}</td>
                        <td className="py-2.5 px-3 font-semibold text-[#132238]">{ic.seller_name}</td>
                        <td className="py-2.5 px-3 font-mono-num text-slate-600">{ic.commission_rate}%</td>
                        <td className="py-2.5 px-3 font-semibold text-[#132238]">{ic.currency_name}</td>
                        <td className="py-2.5 px-3 font-mono-num text-[#132238]">
                          {formatMoney(ic.net_sales, ic.currency_symbol)}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num font-semibold text-[#132238]">
                          {formatMoney(ic.commission_amount, ic.currency_symbol)}
                        </td>
                        <td className="py-2.5 px-3 font-mono-num font-bold text-emerald-700">
                          {ic.commission_egp !== null ? (
                            formatMoney(ic.commission_egp, 'ج.م')
                          ) : (
                            <span className="text-amber-700 font-normal">بانتظار سعر الصرف</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Grouped Bazaar Operating Expenses (1 Group Title -> Multiple Items) */}
          <div className="border border-[#E5E1D8] rounded-xl overflow-hidden">
            <div className="px-4 py-3 bg-[#FAF8F3] border-b border-[#E5E1D8] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Receipt className="w-4 h-4 text-[#C89B3C]" />
                <h4 className="text-sm font-bold text-[#132238]">
                  فواتير ومصاريف المحل التشغيلية (مجمّعة تحت مسمى واحد)
                </h4>
              </div>
              <span className="text-xs font-mono-num font-bold text-red-700">
                الإجمالي المخصوم في الفترة: {formatMoney(live.totals.total_expenses_egp, 'ج.م')}
              </span>
            </div>

            <div className="p-4 space-y-5">
              <form onSubmit={handleAddExpensesGroup} className="space-y-4 bg-[#FAF8F3] border border-[#E5E1D8] rounded-xl p-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#132238] mb-1">
                      المسمى الرئيسي للمجموعة *
                    </label>
                    <input
                      type="text"
                      required
                      list="expense-group-titles"
                      value={expGroupTitle}
                      onChange={(e) => setExpGroupTitle(e.target.value)}
                      placeholder="مثال: مصاريف شهر 12"
                      className="w-full px-3 py-2 bg-white border border-[#D8D3C8] rounded-lg text-base sm:text-sm text-[#132238] focus:placeholder:text-transparent focus:outline-none focus:border-[#132238]"
                    />
                    <datalist id="expense-group-titles">
                      {groupedExpenses.map((g) => (
                        <option key={g.groupTitle} value={g.groupTitle} />
                      ))}
                    </datalist>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#132238] mb-1">تاريخ الصرف *</label>
                    <input
                      type="date"
                      required
                      value={expDate}
                      onChange={(e) => setExpDate(e.target.value)}
                      className="w-full px-3 py-2 bg-white border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num text-[#132238] focus:outline-none focus:border-[#132238]"
                    />
                  </div>
                </div>

                {/* Quick Presets */}
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-slate-600 font-semibold ml-1">إضافة سريعة لبند:</span>
                  {QUICK_EXPENSE_PRESETS.map((preset) => (
                    <button
                      key={preset.title}
                      type="button"
                      onClick={() => applyQuickPreset(preset)}
                      className="px-2.5 py-1 bg-white border border-[#D8D3C8] hover:border-[#132238] rounded-md font-semibold text-[#132238] cursor-pointer"
                    >
                      + {preset.title}
                    </button>
                  ))}
                </div>

                {/* Multi-row Sub-items Builder */}
                <div className="space-y-2.5">
                  {expenseDraftItems.map((draft, idx) => (
                    <div
                      key={idx}
                      className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end bg-white border border-[#E5E1D8] rounded-lg p-3"
                    >
                      <div className="sm:col-span-4">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          اسم البند #{idx + 1} *
                        </label>
                        <input
                          type="text"
                          required
                          value={draft.title}
                          onChange={(e) => updateDraftExpenseItem(idx, { title: e.target.value })}
                          placeholder="مثال: إيجار / كهرباء / نظافة / شحن بضاعة"
                          className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D8D3C8] rounded-lg text-base sm:text-sm text-[#132238] focus:outline-none focus:border-[#132238]"
                        />
                      </div>

                      <div className="sm:col-span-3">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">التصنيف</label>
                        <select
                          value={draft.category}
                          onChange={(e) => updateDraftExpenseItem(idx, { category: e.target.value })}
                          className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D8D3C8] rounded-lg text-base sm:text-sm text-[#132238] focus:outline-none focus:border-[#132238]"
                        >
                          {EXPENSE_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">القيمة (ج.م) *</label>
                        <SmartNumberInput
                          required
                          min="0.01"
                          step="any"
                          value={draft.amount_egp}
                          onValueChange={(val) => updateDraftExpenseItem(idx, { amount_egp: val })}
                          placeholder="0"
                          className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num text-[#132238] focus:outline-none focus:border-[#132238]"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">ملاحظات</label>
                        <input
                          type="text"
                          value={draft.notes}
                          onChange={(e) => updateDraftExpenseItem(idx, { notes: e.target.value })}
                          placeholder="اختياري..."
                          className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D8D3C8] rounded-lg text-base sm:text-sm text-[#132238] focus:outline-none focus:border-[#132238]"
                        />
                      </div>

                      <div className="sm:col-span-1 flex justify-end">
                        {expenseDraftItems.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpenseDraftItems((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="p-2 text-red-600 hover:bg-red-50 rounded-lg cursor-pointer"
                            title="إزالة السطر"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setExpenseDraftItems((prev) => [...prev, createEmptyDraftItem()])}
                    className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-[#D8D3C8] hover:border-[#132238] text-[#132238] text-xs font-semibold rounded-lg cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    إضافة بند آخر تحت نفس المسمى
                  </button>

                  <button
                    type="submit"
                    disabled={savingExpense || printingReport}
                    className="inline-flex items-center gap-1.5 px-5 py-2.5 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg disabled:opacity-50 cursor-pointer"
                  >
                    <Printer className="w-4 h-4 text-[#E5BD67]" />
                    {savingExpense || printingReport ? 'جاري الحفظ والطباعة...' : 'حفظ وطباعة'}
                  </button>
                </div>
              </form>

              {groupedExpenses.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-500 bg-[#FAF8F3] rounded-lg">
                  لا توجد مصاريف مسجلة في هذه الفترة ({summary.period_value}).
                </div>
              ) : (
                <div className="space-y-3">
                  {(() => {
                    const allIds = groupedExpenses.flatMap((g) => g.items.map((it) => it.id));
                    const isConfirmingAll = confirmBulkKey === '__ALL__';
                    const isDeletingAll = bulkDeletingKey === '__ALL__';
                    return (
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-[#FAF8F3] border border-[#E5E1D8] rounded-xl">
                        <span className="text-xs font-bold text-[#132238]">
                          سجل البنود المسجلة ({allIds.length} بند في {groupedExpenses.length} مجموعة)
                        </span>
                        <div className="flex items-center gap-2">
                          {isConfirmingAll ? (
                            <>
                              <button
                                type="button"
                                disabled={isDeletingAll}
                                onClick={() => handleBulkDeleteExpenses(allIds, 'جميع البنود', '__ALL__')}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-lg disabled:opacity-50 cursor-pointer whitespace-nowrap"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                {isDeletingAll ? 'جاري المسح...' : `تأكيد مسح الكل (${allIds.length})`}
                              </button>
                              <button
                                type="button"
                                disabled={isDeletingAll}
                                onClick={() => setConfirmBulkKey(null)}
                                className="px-2.5 py-1.5 bg-white border border-[#D8D3C8] text-slate-700 text-xs font-semibold rounded-lg hover:bg-slate-50 cursor-pointer"
                              >
                                إلغاء
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={Boolean(bulkDeletingKey)}
                              onClick={() => setConfirmBulkKey('__ALL__')}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-red-200 hover:bg-red-50 text-red-700 text-xs font-bold rounded-lg disabled:opacity-50 cursor-pointer whitespace-nowrap"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              مسح جميع البنود ({allIds.length})
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  {groupedExpenses.map((group) => {
                    const groupKey = `group:${group.groupTitle}`;
                    const groupIds = group.items.map((it) => it.id);
                    const isConfirmingGroup = confirmBulkKey === groupKey;
                    const isDeletingGroup = bulkDeletingKey === groupKey;
                    return (
                    <div key={group.groupTitle} className="border border-[#E5E1D8] rounded-xl overflow-hidden">
                      <div className="px-4 py-2.5 bg-[#FAF8F3] border-b border-[#E5E1D8] flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-sm text-[#132238]">{group.groupTitle}</span>
                          <span className="text-[11px] text-slate-500">({group.items.length} بند)</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => setExpGroupTitle(group.groupTitle)}
                            className="text-[11px] font-semibold text-[#132238] hover:underline cursor-pointer whitespace-nowrap"
                          >
                            + إضافة بند لهذا المسمى
                          </button>
                          <span className="text-xs font-mono-num font-bold text-red-700 whitespace-nowrap">
                            الإجمالي: {formatMoney(group.totalEgp, 'ج.م')}
                          </span>
                          {isConfirmingGroup ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isDeletingGroup}
                                onClick={() => handleBulkDeleteExpenses(groupIds, group.groupTitle, groupKey)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold rounded-md disabled:opacity-50 cursor-pointer whitespace-nowrap"
                              >
                                <Trash2 className="w-3 h-3" />
                                {isDeletingGroup ? 'جاري المسح...' : `تأكيد مسح (${group.items.length})`}
                              </button>
                              <button
                                type="button"
                                disabled={isDeletingGroup}
                                onClick={() => setConfirmBulkKey(null)}
                                className="px-2 py-1 bg-white border border-[#D8D3C8] text-slate-600 text-[11px] font-semibold rounded-md hover:bg-slate-50 cursor-pointer"
                              >
                                إلغاء
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={Boolean(bulkDeletingKey)}
                              onClick={() => setConfirmBulkKey(groupKey)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-red-200 hover:bg-red-50 text-red-700 text-[11px] font-bold rounded-md disabled:opacity-50 cursor-pointer whitespace-nowrap"
                            >
                              <Trash2 className="w-3 h-3" />
                              مسح المجموعة
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-right">
                          <thead>
                            <tr className="border-b border-[#F0EDE6] text-slate-500 bg-white">
                              <th className="py-2 px-3 font-semibold">البند</th>
                              <th className="py-2 px-3 font-semibold">التصنيف</th>
                              <th className="py-2 px-3 font-semibold">التاريخ</th>
                              <th className="py-2 px-3 font-semibold">القيمة (ج.م)</th>
                              <th className="py-2 px-3 font-semibold">ملاحظات</th>
                              <th className="py-2 px-3 font-semibold text-center">حذف</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#F0EDE6]">
                            {group.items.map((ex) => (
                              <tr key={ex.id} className="hover:bg-[#FAF8F3]/60">
                                <td className="py-2.5 px-3 font-bold text-[#132238]">{ex.title}</td>
                                <td className="py-2.5 px-3 text-slate-700">{ex.category}</td>
                                <td className="py-2.5 px-3 font-mono-num text-slate-600">{ex.expense_date}</td>
                                <td className="py-2.5 px-3 font-mono-num font-bold text-red-700">
                                  {formatMoney(ex.amount_egp, 'ج.م')}
                                </td>
                                <td className="py-2.5 px-3 text-slate-600">{ex.notes || '—'}</td>
                                <td className="py-2.5 px-3 text-center">
                                  <button
                                    type="button"
                                    disabled={deletingExpId === ex.id}
                                    onClick={() => handleDeleteExpense(ex.id)}
                                    className="inline-flex items-center justify-center p-1.5 rounded-md text-red-600 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
                                    aria-label="حذف المصروف"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Bottom Quick Print & PDF Actions Bar */}
          <div className="bg-[#FAF8F3] border border-[#E5E1D8] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold text-[#132238]">
                إجراءات الطباعة السريعة أسفل التقرير ({summary.report_type_label} — {summary.period_value})
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                اطبع التقرير المالي أو احفظه بصيغة PDF مباشرة بعد مراجعة المصاريف والأرباح دون الحاجة للصعود لأعلى الصفحة.
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={printingReport}
                onClick={handlePrintNowDirect}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-4 h-4 text-[#E5BD67]" />
                {printingReport ? 'جاري التجهيز...' : 'طباعة الفاتورة / التقرير'}
              </button>
              <button
                type="button"
                disabled={generatingPdf}
                onClick={handleDownloadPdf}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold rounded-lg disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <FileDown className="w-4 h-4" />
                {generatingPdf ? 'جاري التجهيز...' : 'تحميل ملف PDF'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
