import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowUpDown, Camera, Check, FileDown, Plus, Printer, RotateCcw, ScanBarcode, Search, Truck, X } from 'lucide-react';
import { apiFetch, formatDateTime, formatMoney } from '../api.ts';
import { downloadSalesInvoicePdf, printSalesInvoice } from '../utils/invoicePrint.ts';
import { downloadSupplierOrderPdf, printSupplierOrderInvoice } from '../utils/supplierPrint.ts';
import { BarcodeScannerModal } from './BarcodeScannerModal.tsx';
import { SmartNumberInput } from './SmartNumberInput.tsx';
import { matchesSearch, normalizeExactCode, normalizeSearchText } from '../utils/search.ts';
import type {
  DamageLogAdmin,
  DamageLogSeller,
  Invoice,
  ProductAdmin,
  ProductSeller,
  PublicUser,
  ReturnRequest,
  SupplierOrderItem,
} from '../types.ts';

interface InvoicesReturnsDamageViewProps {
  user: PublicUser;
  bazaarName?: string;
  initialSubTab?: 'invoices' | 'supplier_invoices' | 'returns' | 'damage';
  todayOnlyDefault?: boolean;
  openReturnSignal?: number;
  openDamageSignal?: number;
  invoices: Invoice[];
  supplierOrders?: SupplierOrderItem[];
  returns: ReturnRequest[];
  damageLogs: (DamageLogAdmin | DamageLogSeller)[];
  products: (ProductAdmin | ProductSeller)[];
  unseenDamageCount?: number;
  onMarkDamageSeen?: () => Promise<void>;
  onRefresh: () => Promise<void>;
}

function playScanBeep(success: boolean) {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = success ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(success ? 960 : 320, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (success ? 0.12 : 0.22));
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (success ? 0.12 : 0.22));
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 300);
  } catch {
    // ignore audio errors
  }
}

export const InvoicesReturnsDamageView: React.FC<InvoicesReturnsDamageViewProps> = ({
  user,
  bazaarName,
  initialSubTab = 'invoices',
  todayOnlyDefault = false,
  openReturnSignal = 0,
  openDamageSignal = 0,
  invoices,
  supplierOrders = [],
  returns,
  damageLogs,
  products,
  unseenDamageCount = 0,
  onMarkDamageSeen,
  onRefresh,
}) => {
  const isAdmin = user.role === 'SUPER_ADMIN' || user.role === 'ADMIN';
  const canReturn = isAdmin || user.custom_permissions.can_request_return;
  const canDamage = isAdmin || user.custom_permissions.can_report_damage;
  const invoicePrintOpts = useMemo(
    () => ({
      bazaarName,
      language: (user.role === 'SELLER' ? 'en' : 'ar') as 'en' | 'ar',
    }),
    [bazaarName, user.role]
  );

  const [subTab, setSubTab] = useState<'invoices' | 'supplier_invoices' | 'returns' | 'damage'>(initialSubTab);
  const [todayOnly, setTodayOnly] = useState<boolean>(todayOnlyDefault);
  const [invoiceSortOrder, setInvoiceSortOrder] = useState<'asc' | 'desc'>('asc');
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [invoiceStatusFilter, setInvoiceStatusFilter] = useState<'ALL' | 'مكتملة' | 'مرتجع جزئي' | 'مسترجعة بالكامل'>('ALL');
  const [invoiceCurrencyFilter, setInvoiceCurrencyFilter] = useState<string>('ALL');
  const [invoiceSellerFilter, setInvoiceSellerFilter] = useState<string>('ALL');
  const [supplierInvoiceSearch, setSupplierInvoiceSearch] = useState('');
  const [supplierInvoiceStatus, setSupplierInvoiceStatus] = useState<'ALL' | 'ORDERED' | 'RECEIVED'>('ALL');
  const [returnsSearch, setReturnsSearch] = useState('');
  const [returnsStatusFilter, setReturnsStatusFilter] = useState<'ALL' | ReturnRequest['status']>('ALL');
  const [damageSearch, setDamageSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  // Return Request Modal (select invoice -> select item -> quantity & reason)
  const [returnModalOpen, setReturnModalOpen] = useState(false);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState('');
  const [selectedItemId, setSelectedItemId] = useState('');
  const [returnQty, setReturnQty] = useState('1');
  const [returnReason, setReturnReason] = useState('');
  const [submittingReturn, setSubmittingReturn] = useState(false);
  const [returnBarcodeInput, setReturnBarcodeInput] = useState('');
  const [returnScanProduct, setReturnScanProduct] = useState<ProductAdmin | ProductSeller | null>(null);
  const [returnScanFeedback, setReturnScanFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Damage Modal
  const [damageModalOpen, setDamageModalOpen] = useState(false);
  const [damageProductId, setDamageProductId] = useState('');
  const [damageQty, setDamageQty] = useState('1');
  const [damageReason, setDamageReason] = useState('');
  const [submittingDamage, setSubmittingDamage] = useState(false);
  const [damageBarcodeInput, setDamageBarcodeInput] = useState('');
  const [damageScanFeedback, setDamageScanFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Camera Barcode Scanner Modal ('return' | 'damage' | null)
  const [scannerMode, setScannerMode] = useState<'return' | 'damage' | null>(null);
  const [scanMatchText, setScanMatchText] = useState<string | null>(null);
  const [scanErrorText, setScanErrorText] = useState<string | null>(null);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    setTodayOnly(todayOnlyDefault);
  }, [todayOnlyDefault]);

  useEffect(() => {
    if (isAdmin && subTab === 'damage' && unseenDamageCount > 0 && onMarkDamageSeen) {
      void onMarkDamageSeen();
    }
  }, [isAdmin, subTab, unseenDamageCount, onMarkDamageSeen]);

  const invoiceCurrencies = useMemo(() => {
    const set = new Set<string>();
    for (const inv of invoices) {
      if (inv.currency_name?.trim()) set.add(inv.currency_name.trim());
    }
    return Array.from(set);
  }, [invoices]);

  const invoiceSellers = useMemo(() => {
    const map = new Map<number, string>();
    for (const inv of invoices) {
      if (inv.seller_id && inv.seller_name) map.set(inv.seller_id, inv.seller_name);
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [invoices]);

  useEffect(() => {
    if (invoiceCurrencyFilter !== 'ALL' && !invoiceCurrencies.includes(invoiceCurrencyFilter)) {
      setInvoiceCurrencyFilter('ALL');
    }
  }, [invoiceCurrencies, invoiceCurrencyFilter]);

  useEffect(() => {
    if (invoiceSellerFilter !== 'ALL' && !invoiceSellers.some((s) => String(s.id) === invoiceSellerFilter)) {
      setInvoiceSellerFilter('ALL');
    }
  }, [invoiceSellers, invoiceSellerFilter]);

  const todayPrefix = new Date().toISOString().slice(0, 10);
  const displayedInvoices = useMemo(() => {
    const filtered = invoices.filter((inv) => {
      if (todayOnly && !inv.created_at.startsWith(todayPrefix)) return false;
      if (invoiceStatusFilter !== 'ALL' && inv.status_label !== invoiceStatusFilter) return false;
      if (invoiceCurrencyFilter !== 'ALL' && inv.currency_name !== invoiceCurrencyFilter) return false;
      if (invoiceSellerFilter !== 'ALL' && String(inv.seller_id) !== invoiceSellerFilter) return false;
      return matchesSearch(
        invoiceSearch,
        inv.invoice_number,
        `#${inv.invoice_number}`,
        inv.seller_name,
        inv.currency_name,
        inv.currency_symbol,
        inv.status_label,
        inv.created_at.slice(0, 10),
        inv.items.map((it) => it.product_name_snapshot),
        inv.return_reasons
      );
    });
    filtered.sort((a, b) =>
      invoiceSortOrder === 'asc'
        ? a.invoice_number - b.invoice_number
        : b.invoice_number - a.invoice_number
    );
    return filtered;
  }, [
    invoices,
    todayOnly,
    todayPrefix,
    invoiceStatusFilter,
    invoiceCurrencyFilter,
    invoiceSellerFilter,
    invoiceSearch,
    invoiceSortOrder,
  ]);

  const filteredSupplierOrders = useMemo(() => {
    return supplierOrders.filter((o) => {
      if (supplierInvoiceStatus !== 'ALL' && o.status !== supplierInvoiceStatus) return false;
      const statusArabic = o.status === 'RECEIVED' ? 'تم الاستلام مستلمة' : 'تحت الطلب مطلوبة';
      return matchesSearch(
        supplierInvoiceSearch,
        o.id,
        `#${o.id}`,
        o.supplier_name,
        o.supplier_phone,
        o.item_name,
        o.category,
        o.order_date,
        o.expected_date,
        o.notes,
        statusArabic
      );
    });
  }, [supplierOrders, supplierInvoiceStatus, supplierInvoiceSearch]);

  const filteredReturns = useMemo(() => {
    return returns.filter((rr) => {
      if (returnsStatusFilter !== 'ALL' && rr.status !== returnsStatusFilter) return false;
      const statusArabic =
        rr.status === 'PENDING'
          ? 'بانتظار موافقة معلق'
          : rr.status === 'APPROVED'
            ? 'تمت الموافقة معتمد'
            : rr.status === 'REJECTED'
              ? 'مرفوض'
              : 'مكتمل تم الاسترجاع';
      return matchesSearch(
        returnsSearch,
        rr.invoice_number,
        `#${rr.invoice_number}`,
        rr.product_name_snapshot,
        rr.requested_by_name,
        rr.approved_by_name,
        rr.seller_name,
        rr.return_reason,
        rr.currency_name,
        statusArabic
      );
    });
  }, [returns, returnsStatusFilter, returnsSearch]);

  const filteredDamageLogs = useMemo(() => {
    return damageLogs.filter((d) =>
      matchesSearch(
        damageSearch,
        d.product_name_snapshot,
        d.reporter_name,
        d.reason,
        'currency_name' in d ? d.currency_name : '',
        d.created_at.slice(0, 10)
      )
    );
  }, [damageLogs, damageSearch]);

  // Compute remaining returnable quantity per invoice_item_id (excluding already returned + PENDING/APPROVED requests)
  const reservedQtyByItem = useMemo(() => {
    const map = new Map<number, number>();
    for (const rr of returns) {
      if (rr.status === 'PENDING' || rr.status === 'APPROVED') {
        map.set(rr.invoice_item_id, (map.get(rr.invoice_item_id) ?? 0) + rr.return_quantity);
      }
    }
    return map;
  }, [returns]);

  const returnableInvoices = useMemo(() => {
    return invoices
      .map((inv) => {
        const availableItems = inv.items
          .map((item) => {
            const reserved = reservedQtyByItem.get(item.id) ?? 0;
            const available = item.quantity - item.returned_quantity - reserved;
            return { ...item, availableToReturn: available };
          })
          .filter((item) => item.availableToReturn > 0);
        return { ...inv, availableItems };
      })
      .filter((inv) => inv.availableItems.length > 0)
      .sort((a, b) => a.invoice_number - b.invoice_number);
  }, [invoices, reservedQtyByItem]);

  const modalReturnInvoices = useMemo(() => {
    if (!returnScanProduct) return returnableInvoices;
    const targetName = normalizeSearchText(returnScanProduct.name);
    return returnableInvoices
      .filter((inv) =>
        inv.availableItems.some(
          (it) =>
            it.product_id === returnScanProduct.id ||
            normalizeSearchText(it.product_name_snapshot) === targetName
        )
      )
      .sort((a, b) => b.invoice_number - a.invoice_number);
  }, [returnableInvoices, returnScanProduct]);

  const selectedInvoice = useMemo(
    () => returnableInvoices.find((inv) => String(inv.id) === selectedInvoiceId) ?? null,
    [returnableInvoices, selectedInvoiceId]
  );

  const selectedItem = useMemo(
    () => selectedInvoice?.availableItems.find((it) => String(it.id) === selectedItemId) ?? null,
    [selectedInvoice, selectedItemId]
  );

  const findProductByScan = useCallback(
    (rawCode: string): ProductAdmin | ProductSeller | null => {
      const clean = normalizeExactCode(rawCode);
      if (!clean) return null;
      return (
        products.find(
          (p) =>
            (p.barcode && normalizeExactCode(p.barcode) === clean) ||
            (p.sku && normalizeExactCode(p.sku) === clean)
        ) ?? null
      );
    },
    [products]
  );

  const handleReturnBarcodeScan = useCallback(
    (rawCode: string, fromCamera = false) => {
      const clean = rawCode.trim();
      if (!clean) return;
      if (!canReturn) {
        playScanBeep(false);
        const msg = 'ليس لديك صلاحية تسجيل طلبات الاسترجاع';
        setScanErrorText(msg);
        setReturnScanFeedback({ type: 'error', text: msg });
        return;
      }

      const matched = findProductByScan(clean);
      if (!matched) {
        playScanBeep(false);
        const msg = `لم يتم العثور على صنف بالباركود أو الكود: ${clean}`;
        setScanMatchText(null);
        setScanErrorText(msg);
        setReturnScanFeedback({ type: 'error', text: msg });
        return;
      }

      const targetName = matched.name.trim().toLowerCase();
      const sortedNewest = [...returnableInvoices].sort((a, b) => b.invoice_number - a.invoice_number);
      const matchingPairs: Array<{
        inv: (typeof returnableInvoices)[number];
        item: (typeof returnableInvoices)[number]['availableItems'][number];
      }> = [];

      for (const inv of sortedNewest) {
        for (const it of inv.availableItems) {
          if (it.product_id === matched.id || it.product_name_snapshot.trim().toLowerCase() === targetName) {
            matchingPairs.push({ inv, item: it });
          }
        }
      }

      if (matchingPairs.length === 0) {
        playScanBeep(false);
        const msg = `الصنف "${matched.name}" لا يوجد له فواتير مباعة متاحة للاسترجاع حالياً.`;
        setScanMatchText(null);
        setScanErrorText(msg);
        setReturnScanFeedback({ type: 'error', text: msg });
        return;
      }

      playScanBeep(true);
      const existingPair =
        returnModalOpen && selectedItemId
          ? matchingPairs.find((p) => String(p.item.id) === selectedItemId)
          : undefined;
      const chosen = existingPair ?? matchingPairs[0];

      setReturnScanProduct(matched);
      setSelectedInvoiceId(String(chosen.inv.id));
      setSelectedItemId(String(chosen.item.id));

      if (existingPair) {
        const currentQty = Math.max(1, Number(returnQty) || 1);
        const nextQty = Math.min(chosen.item.availableToReturn, currentQty + 1);
        setReturnQty(String(nextQty));
      } else {
        setReturnQty('1');
      }

      const okMsg = `تم تحديد "${matched.name}" من فاتورة #${chosen.inv.invoice_number} (المتاح للاسترجاع: ${chosen.item.availableToReturn} قطعة)`;
      setScanErrorText(null);
      setScanMatchText(okMsg);
      setReturnScanFeedback({ type: 'success', text: okMsg });
      setReturnBarcodeInput('');
      setError(null);
      setSubTab('returns');
      setReturnModalOpen(true);

      if (fromCamera) {
        setScannerMode(null);
      }
    },
    [canReturn, findProductByScan, returnableInvoices, returnModalOpen, selectedItemId, returnQty]
  );

  const handleDamageBarcodeScan = useCallback(
    (rawCode: string, fromCamera = false) => {
      const clean = rawCode.trim();
      if (!clean) return;
      if (!canDamage) {
        playScanBeep(false);
        const msg = 'ليس لديك صلاحية تسجيل الهالك والتالف';
        setScanErrorText(msg);
        setDamageScanFeedback({ type: 'error', text: msg });
        return;
      }

      const matched = findProductByScan(clean);
      if (!matched) {
        playScanBeep(false);
        const msg = `لم يتم العثور على صنف بالباركود أو الكود: ${clean}`;
        setScanMatchText(null);
        setScanErrorText(msg);
        setDamageScanFeedback({ type: 'error', text: msg });
        return;
      }

      const hasStock = matched.stock_quantity !== null ? matched.stock_quantity > 0 : Boolean(matched.in_stock);
      if (!hasStock) {
        playScanBeep(false);
        const msg = `الصنف "${matched.name}" غير متاح بالمخزون حالياً لتسجيل هالك.`;
        setScanMatchText(null);
        setScanErrorText(msg);
        setDamageScanFeedback({ type: 'error', text: msg });
        return;
      }

      playScanBeep(true);
      const sameProductAlready = damageModalOpen && damageProductId === String(matched.id);
      setDamageProductId(String(matched.id));

      if (sameProductAlready) {
        const currentQty = Math.max(1, Number(damageQty) || 1);
        const nextQty =
          matched.stock_quantity !== null ? Math.min(matched.stock_quantity, currentQty + 1) : currentQty + 1;
        setDamageQty(String(nextQty));
      } else {
        setDamageQty('1');
      }

      const okMsg = `تم تحديد الصنف التالف: "${matched.name}"${matched.stock_quantity !== null ? ` (المتاح بالمخزون: ${matched.stock_quantity})` : ''}`;
      setScanErrorText(null);
      setScanMatchText(okMsg);
      setDamageScanFeedback({ type: 'success', text: okMsg });
      setDamageBarcodeInput('');
      setError(null);
      setSubTab('damage');
      setDamageModalOpen(true);

      if (fromCamera) {
        setScannerMode(null);
      }
    },
    [canDamage, findProductByScan, damageModalOpen, damageProductId, damageQty]
  );

  // Hardware USB/Bluetooth barcode scanner listener
  const wedgeBufferRef = useRef<{ value: string; lastTime: number }>({ value: '', lastTime: 0 });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        return;
      }
      const activeMode = returnModalOpen
        ? 'return'
        : damageModalOpen
          ? 'damage'
          : subTab === 'returns' && canReturn
            ? 'return'
            : subTab === 'damage' && canDamage
              ? 'damage'
              : null;
      if (!activeMode) return;

      const now = Date.now();
      if (now - wedgeBufferRef.current.lastTime > 120) {
        wedgeBufferRef.current.value = '';
      }
      wedgeBufferRef.current.lastTime = now;

      if (e.key === 'Enter') {
        const scanned = wedgeBufferRef.current.value.trim();
        wedgeBufferRef.current.value = '';
        if (scanned.length >= 4) {
          e.preventDefault();
          if (activeMode === 'return') {
            handleReturnBarcodeScan(scanned);
          } else {
            handleDamageBarcodeScan(scanned);
          }
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        wedgeBufferRef.current.value += e.key;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [returnModalOpen, damageModalOpen, subTab, canReturn, canDamage, handleReturnBarcodeScan, handleDamageBarcodeScan]);

  const openReturnModal = (prefillInvoiceId?: number, prefillItemId?: number) => {
    setError(null);
    setReturnBarcodeInput('');
    setReturnScanProduct(null);
    setReturnScanFeedback(null);
    if (prefillInvoiceId && prefillItemId) {
      setSelectedInvoiceId(String(prefillInvoiceId));
      setSelectedItemId(String(prefillItemId));
    } else if (returnableInvoices.length > 0) {
      const firstInv = returnableInvoices[0];
      setSelectedInvoiceId(String(firstInv.id));
      setSelectedItemId(String(firstInv.availableItems[0]?.id ?? ''));
    } else {
      setSelectedInvoiceId('');
      setSelectedItemId('');
    }
    setReturnQty('1');
    setReturnReason('');
    setReturnModalOpen(true);
  };

  const openDamageModal = () => {
    setError(null);
    setDamageBarcodeInput('');
    setDamageScanFeedback(null);
    setDamageModalOpen(true);
  };

  const openCameraScanner = (mode: 'return' | 'damage') => {
    setScanMatchText(null);
    setScanErrorText(null);
    setScannerMode(mode);
  };

  useEffect(() => {
    if (openReturnSignal > 0 && canReturn) {
      setSubTab('returns');
      openReturnModal();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openReturnSignal]);

  useEffect(() => {
    if (openDamageSignal > 0 && canDamage) {
      setSubTab('damage');
      openDamageModal();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openDamageSignal, canDamage]);

  const pendingCount = useMemo(() => returns.filter((r) => r.status === 'PENDING').length, [returns]);
  const approvedCount = useMemo(() => returns.filter((r) => r.status === 'APPROVED').length, [returns]);

  const totalDamageCostAdmin = useMemo(() => {
    if (!isAdmin) return 0;
    return filteredDamageLogs.reduce((acc, d) => acc + ('total_wholesale_cost' in d ? d.total_wholesale_cost : 0), 0);
  }, [filteredDamageLogs, isAdmin]);

  const handleCreateReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem) return;
    setError(null);
    setSubmittingReturn(true);
    try {
      await apiFetch('/api/returns', {
        method: 'POST',
        body: JSON.stringify({
          invoice_item_id: selectedItem.id,
          return_quantity: Number(returnQty),
          return_reason: returnReason.trim(),
        }),
      });
      setReturnModalOpen(false);
      setReturnReason('');
      setSubTab('returns');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إرسال طلب الاسترجاع');
    } finally {
      setSubmittingReturn(false);
    }
  };

  const handleReturnAction = async (id: number, action: 'approve' | 'reject' | 'confirm') => {
    setError(null);
    setBusyId(id);
    try {
      await apiFetch(`/api/returns/${id}/${action}`, { method: 'POST' });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تنفيذ الإجراء');
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateDamage = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmittingDamage(true);
    try {
      await apiFetch('/api/damage-logs', {
        method: 'POST',
        body: JSON.stringify({
          product_id: Number(damageProductId),
          quantity: Number(damageQty),
          reason: damageReason.trim(),
        }),
      });
      setDamageModalOpen(false);
      setDamageProductId('');
      setDamageQty('1');
      setDamageReason('');
      setSubTab('damage');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الهالك');
    } finally {
      setSubmittingDamage(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#132238]">
            {todayOnly && subTab === 'invoices' ? 'تاريخ مبيعات اليوم' : 'الفواتير والمرتجعات وسجل الهالك'}
          </h2>
          <p className="text-sm text-slate-600">
            دورة الاسترجاع على مستوى القطعة (طلب ثم موافقة الإدارة ثم تأكيد استلام البائع) وتسجيل القطع التالفة.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-white border border-[#E5E1D8] rounded-lg">
            <button
              type="button"
              onClick={() => setSubTab('invoices')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                subTab === 'invoices' ? 'bg-[#132238] text-white' : 'text-slate-600'
              }`}
            >
              فواتير المبيعات
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setSubTab('supplier_invoices')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                  subTab === 'supplier_invoices' ? 'bg-[#132238] text-white' : 'text-slate-600'
                }`}
              >
                <Truck className="w-3.5 h-3.5" />
                <span>فواتير شراء البضائع</span>
                {supplierOrders.length > 0 && (
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold font-mono-num ${
                      subTab === 'supplier_invoices' ? 'bg-[#C89B3C] text-[#132238]' : 'bg-slate-100 text-[#132238]'
                    }`}
                  >
                    {supplierOrders.length}
                  </span>
                )}
              </button>
            )}
            {canReturn && (
              <button
                type="button"
                onClick={() => setSubTab('returns')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                  subTab === 'returns' ? 'bg-[#132238] text-white' : 'text-slate-600'
                }`}
              >
                <span>طلبات الاسترجاع</span>
                {pendingCount + approvedCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-[#132238] text-[10px] font-bold font-mono-num">
                    {pendingCount + approvedCount}
                  </span>
                )}
              </button>
            )}
            {canDamage && (
              <button
                type="button"
                onClick={() => setSubTab('damage')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                  subTab === 'damage' ? 'bg-[#132238] text-white' : 'text-slate-600'
                }`}
              >
                <span>سجل الهالك والتالف</span>
                {isAdmin && unseenDamageCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-bold font-mono-num">
                    {unseenDamageCount}
                  </span>
                )}
              </button>
            )}
          </div>

          {canReturn && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => openCameraScanner('return')}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold rounded-lg cursor-pointer"
                title="مسح باركود قطعة لتجهيز طلب الاسترجاع فوراً"
              >
                <ScanBarcode className="w-4 h-4" />
                استرجاع بالباركود
              </button>
              <button
                type="button"
                onClick={() => openReturnModal()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                طلب استرجاع جديد
              </button>
            </div>
          )}

          {canDamage && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => openCameraScanner('damage')}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-bold rounded-lg cursor-pointer"
                title="مسح باركود قطعة تالفة لتسجيلها في سجل الهالك"
              >
                <ScanBarcode className="w-4 h-4" />
                هالك بالباركود
              </button>
              <button
                type="button"
                onClick={openDamageModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-lg cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                تسجيل هالك جديد
              </button>
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">{error}</div>
      )}

      {/* Invoices Tab */}
      {subTab === 'invoices' && (
        <div className="space-y-3">
          <div className="bg-white border border-[#E5E1D8] rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="relative flex-1 min-w-[200px] sm:max-w-xs">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={invoiceSearch}
                onChange={(e) => setInvoiceSearch(e.target.value)}
                placeholder="بحث برقم الفاتورة، الصنف، البائع، أو العملة..."
                className="w-full pr-9 pl-8 py-1.5 bg-[#FAF8F3] border border-[#D8D3C8] rounded-lg text-xs text-[#132238] focus:outline-none focus:border-[#132238]"
              />
              {invoiceSearch && (
                <button
                  type="button"
                  onClick={() => setInvoiceSearch('')}
                  className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#132238] p-0.5 cursor-pointer"
                  aria-label="مسح البحث"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={invoiceStatusFilter}
                onChange={(e) =>
                  setInvoiceStatusFilter(e.target.value as 'ALL' | 'مكتملة' | 'مرتجع جزئي' | 'مسترجعة بالكامل')
                }
                className="px-2.5 py-1.5 border border-[#D8D3C8] rounded-lg text-xs bg-white text-[#132238] focus:outline-none"
              >
                <option value="ALL">كل الحالات</option>
                <option value="مكتملة">مكتملة</option>
                <option value="مرتجع جزئي">مرتجع جزئي</option>
                <option value="مسترجعة بالكامل">مسترجعة بالكامل</option>
              </select>

              {invoiceCurrencies.length > 1 && (
                <select
                  value={invoiceCurrencyFilter}
                  onChange={(e) => setInvoiceCurrencyFilter(e.target.value)}
                  className="px-2.5 py-1.5 border border-[#D8D3C8] rounded-lg text-xs bg-white text-[#132238] focus:outline-none"
                >
                  <option value="ALL">كل العملات</option>
                  {invoiceCurrencies.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              )}

              {isAdmin && invoiceSellers.length > 1 && (
                <select
                  value={invoiceSellerFilter}
                  onChange={(e) => setInvoiceSellerFilter(e.target.value)}
                  className="px-2.5 py-1.5 border border-[#D8D3C8] rounded-lg text-xs bg-white text-[#132238] focus:outline-none"
                >
                  <option value="ALL">كل البائعين</option>
                  {invoiceSellers.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={() => setInvoiceSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#E5E1D8] hover:border-[#132238] rounded-lg text-xs font-semibold text-[#132238] cursor-pointer"
              >
                <ArrowUpDown className="w-3.5 h-3.5 text-[#C89B3C]" />
                {invoiceSortOrder === 'asc' ? 'من الأول للآخر' : 'الأحدث أولاً'}
              </button>

              <div className="flex items-center gap-1 p-1 bg-[#FAF8F3] border border-[#E5E1D8] rounded-lg">
                <button
                  type="button"
                  onClick={() => setTodayOnly(true)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md cursor-pointer ${
                    todayOnly ? 'bg-[#132238] text-white' : 'text-slate-600'
                  }`}
                >
                  اليوم فقط
                </button>
                <button
                  type="button"
                  onClick={() => setTodayOnly(false)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md cursor-pointer ${
                    !todayOnly ? 'bg-[#132238] text-white' : 'text-slate-600'
                  }`}
                >
                  الكل
                </button>
              </div>
            </div>
          </div>

          <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
            {displayedInvoices.length === 0 ? (
              <div className="p-10 text-center space-y-2.5 text-sm text-slate-500">
                <p>
                  {invoiceSearch || invoiceStatusFilter !== 'ALL' || invoiceCurrencyFilter !== 'ALL' || invoiceSellerFilter !== 'ALL'
                    ? 'لا توجد فواتير مطابقة للبحث أو الفلاتر المحددة.'
                    : todayOnly
                      ? 'لا توجد فواتير مسجلة اليوم حتى الآن.'
                      : 'لا توجد فواتير مسجلة حتى الآن.'}
                </p>
                {(invoiceSearch || invoiceStatusFilter !== 'ALL' || invoiceCurrencyFilter !== 'ALL' || invoiceSellerFilter !== 'ALL' || todayOnly) && (
                  <button
                    type="button"
                    onClick={() => {
                      setInvoiceSearch('');
                      setInvoiceStatusFilter('ALL');
                      setInvoiceCurrencyFilter('ALL');
                      setInvoiceSellerFilter('ALL');
                      setTodayOnly(false);
                    }}
                    className="px-3.5 py-1.5 rounded-lg bg-[#132238] text-white text-xs font-semibold cursor-pointer"
                  >
                    عرض كل الفواتير وإزالة الفلاتر
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-[#E5E1D8]">
                {displayedInvoices.map((inv) => (
                  <div key={inv.id} className="p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2.5 text-sm">
                        <span className="font-mono-num font-bold text-[#132238]">فاتورة #{inv.invoice_number}</span>
                        <span className="text-slate-400">·</span>
                        <span className="text-slate-700">البائع: {inv.seller_name}</span>
                        <span className="text-slate-400">·</span>
                        <span className="text-xs text-slate-500 font-mono-num">{formatDateTime(inv.created_at)}</span>
                        <span className="text-slate-400">·</span>
                        <span
                          className={`text-xs font-bold ${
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
                      <div className="flex flex-wrap items-center gap-3 text-sm">
                        <span>
                          العملة: <strong className="text-[#132238]">{inv.currency_name}</strong>
                        </span>
                        <span>
                          الصافي:{' '}
                          <strong className="font-mono-num text-[#132238]">
                            {formatMoney(inv.net_total, inv.currency_symbol)}
                          </strong>
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void printSalesInvoice(inv, invoicePrintOpts).catch((err) =>
                                setError(err instanceof Error ? err.message : 'تعذر الطباعة')
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#FAF8F3] border border-[#D8D3C8] hover:border-[#132238] rounded-lg text-xs font-bold text-[#132238] cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5 text-[#C89B3C]" />
                            طباعة الفاتورة
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void downloadSalesInvoicePdf(inv, invoicePrintOpts).catch((err) =>
                                setError(err instanceof Error ? err.message : 'تعذر تحميل PDF')
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-[#D8D3C8] hover:border-[#132238] rounded-lg text-xs font-bold text-[#132238] cursor-pointer"
                            title="تحميل فاتورة PDF"
                          >
                            <FileDown className="w-3.5 h-3.5 text-[#C89B3C]" />
                            PDF
                          </button>
                        </div>
                      </div>
                    </div>

                    {isAdmin && inv.return_reasons.length > 0 && (
                      <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                        أسباب استرجاع مسجلة على الفاتورة: {inv.return_reasons.join(' | ')}
                      </div>
                    )}

                    {/* Desktop Item Table */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-xs text-right">
                        <thead>
                          <tr className="border-b border-[#F0EDE6] text-slate-500">
                            <th className="py-2 px-2">الصنف</th>
                            <th className="py-2 px-2">المباع</th>
                            <th className="py-2 px-2">المرتجع</th>
                            <th className="py-2 px-2">العملة</th>
                            <th className="py-2 px-2">سعر القطعة</th>
                            <th className="py-2 px-2">الإجمالي الصافي</th>
                            {canReturn && <th className="py-2 px-2">استرجاع</th>}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F5F2EC]">
                          {inv.items.map((item) => {
                            const activeQty = item.quantity - item.returned_quantity;
                            const reserved = reservedQtyByItem.get(item.id) ?? 0;
                            const canRequestMore = activeQty - reserved > 0;
                            return (
                              <tr key={item.id}>
                                <td className="py-2 px-2 font-semibold text-[#132238]">{item.product_name_snapshot}</td>
                                <td className="py-2 px-2 font-mono-num">{item.quantity}</td>
                                <td className="py-2 px-2 font-mono-num text-amber-700">{item.returned_quantity}</td>
                                <td className="py-2 px-2">{item.currency_name}</td>
                                <td className="py-2 px-2 font-mono-num">
                                  {formatMoney(item.unit_sell_price, item.currency_symbol)}
                                </td>
                                <td className="py-2 px-2 font-mono-num font-bold text-[#132238]">
                                  {formatMoney(activeQty * item.unit_sell_price, item.currency_symbol)}
                                </td>
                                {canReturn && (
                                  <td className="py-2 px-2">
                                    {canRequestMore ? (
                                      <button
                                        type="button"
                                        onClick={() => openReturnModal(inv.id, item.id)}
                                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#132238] hover:underline cursor-pointer whitespace-nowrap"
                                      >
                                        <RotateCcw className="w-3.5 h-3.5" />
                                        طلب استرجاع
                                      </button>
                                    ) : activeQty === 0 ? (
                                      <span className="text-slate-400">مسترجع بالكامل</span>
                                    ) : (
                                      <span className="text-amber-700">قيد طلب الاسترجاع</span>
                                    )}
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Item Cards (zero horizontal scroll) */}
                    <div className="md:hidden divide-y divide-[#F5F2EC] bg-[#FAF8F3] rounded-lg border border-[#ECE7DC]">
                      {inv.items.map((item) => {
                        const activeQty = item.quantity - item.returned_quantity;
                        const reserved = reservedQtyByItem.get(item.id) ?? 0;
                        const canRequestMore = activeQty - reserved > 0;
                        return (
                          <div key={item.id} className="p-3 space-y-1.5 text-xs">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-[#132238]">{item.product_name_snapshot}</span>
                              <span className="font-mono-num font-bold text-[#132238]">
                                {formatMoney(activeQty * item.unit_sell_price, item.currency_symbol)}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-3 text-slate-600 font-mono-num">
                              <span>مباع: {item.quantity}</span>
                              {item.returned_quantity > 0 && (
                                <span className="text-amber-700">مرتجع: {item.returned_quantity}</span>
                              )}
                              <span>القطعة: {formatMoney(item.unit_sell_price, item.currency_symbol)}</span>
                            </div>
                            {canReturn && (
                              <div className="pt-1">
                                {canRequestMore ? (
                                  <button
                                    type="button"
                                    onClick={() => openReturnModal(inv.id, item.id)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-[#D8D3C8] rounded-md text-xs font-semibold text-[#132238] cursor-pointer"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    طلب استرجاع
                                  </button>
                                ) : activeQty === 0 ? (
                                  <span className="text-slate-400">مسترجع بالكامل</span>
                                ) : (
                                  <span className="text-amber-700 font-medium">قيد طلب الاسترجاع</span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Supplier Purchase Invoices Tab (Admin Only) */}
      {subTab === 'supplier_invoices' && isAdmin && (
        <div className="space-y-4">
          <div className="bg-white border border-[#E5E1D8] rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="relative flex-1 min-w-[200px] sm:max-w-xs">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={supplierInvoiceSearch}
                onChange={(e) => setSupplierInvoiceSearch(e.target.value)}
                placeholder="بحث برقم الفاتورة، المورد، الصنف، أو الهاتف..."
                className="w-full pr-9 pl-8 py-1.5 bg-[#FAF8F3] border border-[#D8D3C8] rounded-lg text-xs text-[#132238] focus:outline-none focus:border-[#132238]"
              />
              {supplierInvoiceSearch && (
                <button
                  type="button"
                  onClick={() => setSupplierInvoiceSearch('')}
                  className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#132238] p-0.5 cursor-pointer"
                  aria-label="مسح البحث"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div className="flex items-center gap-1 p-1 bg-[#FAF8F3] border border-[#E5E1D8] rounded-lg">
              {(
                [
                  { id: 'ALL', label: 'الكل' },
                  { id: 'ORDERED', label: 'تحت الطلب' },
                  { id: 'RECEIVED', label: 'مستلمة' },
                ] as const
              ).map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setSupplierInvoiceStatus(st.id)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md cursor-pointer ${
                    supplierInvoiceStatus === st.id ? 'bg-[#132238] text-white' : 'text-slate-600'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>

          {(() => {
            const totalCost = filteredSupplierOrders.reduce((s, o) => s + o.total_cost_egp, 0);
            const totalPaid = filteredSupplierOrders.reduce((s, o) => s + o.paid_egp, 0);
            const totalRemaining = filteredSupplierOrders.reduce((s, o) => s + o.remaining_egp, 0);
            return (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-white border border-[#E5E1D8] rounded-xl p-3.5">
                  <div className="text-[11px] text-slate-500">إجمالي فواتير التوريد</div>
                  <div className="text-lg font-bold font-mono-num text-[#132238] mt-1">{filteredSupplierOrders.length}</div>
                </div>
                <div className="bg-white border border-[#E5E1D8] rounded-xl p-3.5">
                  <div className="text-[11px] text-slate-500">إجمالي قيمة البضاعة المشتراة</div>
                  <div className="text-lg font-bold font-mono-num text-[#132238] mt-1">{formatMoney(totalCost, 'ج.م')}</div>
                </div>
                <div className="bg-white border border-[#E5E1D8] rounded-xl p-3.5">
                  <div className="text-[11px] text-slate-500">إجمالي المدفوع للموردين</div>
                  <div className="text-lg font-bold font-mono-num text-emerald-700 mt-1">{formatMoney(totalPaid, 'ج.م')}</div>
                </div>
                <div className="bg-white border border-[#E5E1D8] rounded-xl p-3.5">
                  <div className="text-[11px] text-slate-500">المتبقي المستحق للتجار</div>
                  <div className={`text-lg font-bold font-mono-num mt-1 ${totalRemaining > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                    {formatMoney(totalRemaining, 'ج.م')}
                  </div>
                </div>
              </div>
            );
          })()}

          <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
            {filteredSupplierOrders.length === 0 ? (
              <div className="p-10 text-center space-y-2.5 text-sm text-slate-500">
                <p>
                  {supplierInvoiceSearch || supplierInvoiceStatus !== 'ALL'
                    ? 'لا توجد فواتير توريد مطابقة للبحث أو الفلتر.'
                    : 'لا توجد فواتير شراء بضائع مسجلة من الموردين والتجار حتى الآن.'}
                </p>
                {(supplierInvoiceSearch || supplierInvoiceStatus !== 'ALL') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSupplierInvoiceSearch('');
                      setSupplierInvoiceStatus('ALL');
                    }}
                    className="px-3.5 py-1.5 rounded-lg bg-[#132238] text-white text-xs font-semibold cursor-pointer"
                  >
                    مسح البحث والفلاتر
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-sm text-right">
                    <thead>
                      <tr className="border-b border-[#E5E1D8] bg-[#FAF8F3] text-xs text-slate-600">
                        <th className="py-3 px-4 font-semibold">فاتورة التوريد</th>
                        <th className="py-3 px-4 font-semibold">المورد / التاجر</th>
                        <th className="py-3 px-4 font-semibold">الصنف</th>
                        <th className="py-3 px-4 font-semibold">الكمية</th>
                        <th className="py-3 px-4 font-semibold">الإجمالي</th>
                        <th className="py-3 px-4 font-semibold">المسدد</th>
                        <th className="py-3 px-4 font-semibold">المتبقي</th>
                        <th className="py-3 px-4 font-semibold">الحالة</th>
                        <th className="py-3 px-4 font-semibold">طباعة</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F0EDE6]">
                      {filteredSupplierOrders.map((o) => (
                        <tr key={o.id} className="hover:bg-[#FAF8F3]">
                          <td className="py-3 px-4 font-mono-num font-bold text-[#132238]">
                            #{o.id}
                            <div className="text-[11px] font-normal text-slate-500">{o.order_date}</div>
                          </td>
                          <td className="py-3 px-4 font-semibold text-[#132238]">
                            {o.supplier_name}
                            {o.supplier_phone && <div className="text-[11px] font-normal font-mono-num text-slate-500">{o.supplier_phone}</div>}
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-[#132238]">{o.item_name}</div>
                            <div className="text-[11px] text-slate-500">{o.category}</div>
                          </td>
                          <td className="py-3 px-4 font-mono-num">{o.quantity}</td>
                          <td className="py-3 px-4 font-mono-num font-bold text-[#132238]">{formatMoney(o.total_cost_egp, 'ج.م')}</td>
                          <td className="py-3 px-4 font-mono-num font-semibold text-emerald-700">{formatMoney(o.paid_egp, 'ج.م')}</td>
                          <td className={`py-3 px-4 font-mono-num font-bold ${o.remaining_egp > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                            {formatMoney(o.remaining_egp, 'ج.م')}
                          </td>
                          <td className="py-3 px-4 text-xs font-bold">
                            {o.status === 'RECEIVED' ? (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800">تم الاستلام</span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800">تحت الطلب</span>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void printSupplierOrderInvoice(o).catch((err) =>
                                    setError(err instanceof Error ? err.message : 'تعذر الطباعة')
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#FAF8F3] hover:bg-[#EFECE4] border border-[#E5E1D8] rounded-md text-xs font-semibold text-[#132238] cursor-pointer"
                              >
                                <Printer className="w-3.5 h-3.5" />
                                طباعة
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void downloadSupplierOrderPdf(o).catch((err) =>
                                    setError(err instanceof Error ? err.message : 'تعذر تحميل PDF')
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2 py-1.5 bg-white hover:bg-[#FAF8F3] border border-[#E5E1D8] rounded-md text-xs font-semibold text-[#132238] cursor-pointer"
                                title="تحميل PDF"
                              >
                                <FileDown className="w-3.5 h-3.5 text-[#C89B3C]" />
                                PDF
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="md:hidden divide-y divide-[#F0EDE6]">
                  {filteredSupplierOrders.map((o) => (
                    <div key={o.id} className="p-4 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-bold text-sm text-[#132238]">فاتورة توريد #{o.id} — {o.item_name}</div>
                          <div className="text-slate-600 mt-0.5">{o.supplier_name} · {o.order_date}</div>
                        </div>
                        {o.status === 'RECEIVED' ? (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold shrink-0">مستلمة</span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 font-bold shrink-0">تحت الطلب</span>
                        )}
                      </div>
                      <div className="grid grid-cols-3 gap-2 bg-[#FAF8F3] border border-[#ECE7DC] rounded-lg p-2.5 font-mono-num">
                        <div>
                          <div className="text-[10px] text-slate-500">الإجمالي</div>
                          <div className="font-bold text-[#132238]">{formatMoney(o.total_cost_egp, 'ج.م')}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500">المسدد</div>
                          <div className="font-bold text-emerald-700">{formatMoney(o.paid_egp, 'ج.م')}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500">المتبقي</div>
                          <div className={`font-bold ${o.remaining_egp > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                            {formatMoney(o.remaining_egp, 'ج.م')}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-slate-500 font-mono-num">الكمية: {o.quantity} قطعة</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void printSupplierOrderInvoice(o).catch((err) =>
                                setError(err instanceof Error ? err.message : 'تعذر الطباعة')
                              )
                            }
                            className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#132238] text-white rounded-md font-semibold cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            طباعة
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void downloadSupplierOrderPdf(o).catch((err) =>
                                setError(err instanceof Error ? err.message : 'تعذر تحميل PDF')
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-[#D8D3C8] text-[#132238] rounded-md font-semibold cursor-pointer"
                          >
                            <FileDown className="w-3.5 h-3.5 text-[#C89B3C]" />
                            PDF
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Returns Workflow Tab */}
      {subTab === 'returns' && (
        <div className="space-y-3">
          <div className="bg-white border border-[#E5E1D8] rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="relative flex-1 min-w-[200px] sm:max-w-xs">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={returnsSearch}
                onChange={(e) => setReturnsSearch(e.target.value)}
                placeholder="بحث برقم الفاتورة، الصنف، البائع، أو السبب..."
                className="w-full pr-9 pl-8 py-1.5 bg-[#FAF8F3] border border-[#D8D3C8] rounded-lg text-xs text-[#132238] focus:outline-none focus:border-[#132238]"
              />
              {returnsSearch && (
                <button
                  type="button"
                  onClick={() => setReturnsSearch('')}
                  className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#132238] p-0.5 cursor-pointer"
                  aria-label="مسح البحث"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#FAF8F3] border border-[#E5E1D8] rounded-lg">
              {(
                [
                  { id: 'ALL', label: 'الكل' },
                  { id: 'PENDING', label: 'معلق' },
                  { id: 'APPROVED', label: 'موافق عليه' },
                  { id: 'COMPLETED', label: 'مكتمل' },
                  { id: 'REJECTED', label: 'مرفوض' },
                ] as const
              ).map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setReturnsStatusFilter(st.id)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md cursor-pointer ${
                    returnsStatusFilter === st.id ? 'bg-[#132238] text-white' : 'text-slate-600'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>

        <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
          {filteredReturns.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm text-slate-500">
                {returnsSearch || returnsStatusFilter !== 'ALL'
                  ? 'لا توجد طلبات استرجاع مطابقة للبحث أو الفلتر.'
                  : 'لا توجد طلبات استرجاع مسجلة.'}
              </p>
              {(returnsSearch || returnsStatusFilter !== 'ALL') ? (
                <button
                  type="button"
                  onClick={() => {
                    setReturnsSearch('');
                    setReturnsStatusFilter('ALL');
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-[#132238] text-white text-xs font-semibold cursor-pointer"
                >
                  مسح البحث والفلاتر
                </button>
              ) : canReturn && (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => openCameraScanner('return')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold rounded-lg cursor-pointer"
                  >
                    <ScanBarcode className="w-4 h-4" />
                    مسح باركود للاسترجاع
                  </button>
                  <button
                    type="button"
                    onClick={() => openReturnModal()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    تسجيل طلب استرجاع جديد
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-sm text-right">
                  <thead>
                    <tr className="border-b border-[#E5E1D8] bg-[#FAF8F3] text-xs text-slate-600">
                      <th className="py-3 px-4 font-semibold">الفاتورة</th>
                      <th className="py-3 px-4 font-semibold">الصنف</th>
                      <th className="py-3 px-4 font-semibold">الكمية</th>
                      <th className="py-3 px-4 font-semibold">العملة</th>
                      <th className="py-3 px-4 font-semibold">المبلغ</th>
                      <th className="py-3 px-4 font-semibold">سبب الاسترجاع</th>
                      <th className="py-3 px-4 font-semibold">الحالة</th>
                      <th className="py-3 px-4 font-semibold">إجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EDE6]">
                    {filteredReturns.map((rr) => (
                      <tr key={rr.id} className="hover:bg-[#FAF8F3]">
                        <td className="py-3 px-4 font-mono-num font-semibold text-[#132238]">
                          #{rr.invoice_number}
                          <div className="text-xs font-normal text-slate-500">{rr.requested_by_name}</div>
                        </td>
                        <td className="py-3 px-4 font-semibold text-[#132238]">{rr.product_name_snapshot}</td>
                        <td className="py-3 px-4 font-mono-num">{rr.return_quantity}</td>
                        <td className="py-3 px-4">{rr.currency_name}</td>
                        <td className="py-3 px-4 font-mono-num font-semibold">
                          {formatMoney(rr.unit_sell_price * rr.return_quantity, rr.currency_symbol)}
                        </td>
                        <td className="py-3 px-4 text-slate-700 max-w-[240px]">{rr.return_reason}</td>
                        <td className="py-3 px-4 text-xs font-semibold">
                          {rr.status === 'PENDING' && <span className="text-amber-700">بانتظار موافقة الأدمن</span>}
                          {rr.status === 'APPROVED' && (
                            <span className="text-blue-700">
                              تمت الموافقة{rr.approved_by_name ? ` (${rr.approved_by_name})` : ''} · بانتظار تأكيد الاستلام
                            </span>
                          )}
                          {rr.status === 'REJECTED' && <span className="text-red-700">مرفوض</span>}
                          {rr.status === 'COMPLETED' && <span className="text-emerald-700">تم الاسترجاع والتسوية</span>}
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex flex-wrap items-center gap-2">
                            {isAdmin && rr.status === 'PENDING' && (
                              <>
                                <button
                                  type="button"
                                  disabled={busyId === rr.id}
                                  onClick={() => handleReturnAction(rr.id, 'approve')}
                                  className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md text-xs font-semibold cursor-pointer"
                                >
                                  موافقة
                                </button>
                                <button
                                  type="button"
                                  disabled={busyId === rr.id}
                                  onClick={() => handleReturnAction(rr.id, 'reject')}
                                  className="px-2.5 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-md text-xs font-semibold cursor-pointer"
                                >
                                  رفض
                                </button>
                              </>
                            )}
                            {rr.status === 'APPROVED' &&
                              (isAdmin || rr.requested_by === user.id || rr.seller_id === user.id) && (
                                <button
                                  type="button"
                                  disabled={busyId === rr.id}
                                  onClick={() => handleReturnAction(rr.id, 'confirm')}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#132238] hover:bg-[#1C3150] text-white rounded-md text-xs font-semibold cursor-pointer"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  تأكيد إتمام الاسترجاع
                                </button>
                              )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Cards for Returns */}
              <div className="md:hidden divide-y divide-[#F0EDE6]">
                {filteredReturns.map((rr) => (
                  <div key={rr.id} className="p-4 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-sm text-[#132238]">
                        فاتورة #{rr.invoice_number} · {rr.product_name_snapshot}
                      </span>
                      <span className="font-mono-num font-bold text-[#132238]">
                        {formatMoney(rr.unit_sell_price * rr.return_quantity, rr.currency_symbol)}
                      </span>
                    </div>
                    <div className="text-slate-600">
                      {rr.requested_by_name} · الكمية: <span className="font-mono-num">{rr.return_quantity}</span> · العملة: {rr.currency_name}
                    </div>
                    <div className="text-slate-700">السبب: {rr.return_reason}</div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="font-bold">
                        {rr.status === 'PENDING' && <span className="text-amber-700">بانتظار موافقة الأدمن</span>}
                        {rr.status === 'APPROVED' && <span className="text-blue-700">معتمد · بانتظار التأكيد</span>}
                        {rr.status === 'REJECTED' && <span className="text-red-700">مرفوض</span>}
                        {rr.status === 'COMPLETED' && <span className="text-emerald-700">تم الاسترجاع والتسوية</span>}
                      </span>
                      <div className="flex items-center gap-2">
                        {isAdmin && rr.status === 'PENDING' && (
                          <>
                            <button
                              type="button"
                              disabled={busyId === rr.id}
                              onClick={() => handleReturnAction(rr.id, 'approve')}
                              className="px-3 py-1.5 bg-emerald-600 text-white rounded-md font-semibold cursor-pointer"
                            >
                              موافقة
                            </button>
                            <button
                              type="button"
                              disabled={busyId === rr.id}
                              onClick={() => handleReturnAction(rr.id, 'reject')}
                              className="px-3 py-1.5 bg-red-600 text-white rounded-md font-semibold cursor-pointer"
                            >
                              رفض
                            </button>
                          </>
                        )}
                        {rr.status === 'APPROVED' &&
                          (isAdmin || rr.requested_by === user.id || rr.seller_id === user.id) && (
                            <button
                              type="button"
                              disabled={busyId === rr.id}
                              onClick={() => handleReturnAction(rr.id, 'confirm')}
                              className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#132238] text-white rounded-md font-semibold cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              تأكيد إتمام الاسترجاع
                            </button>
                          )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
        </div>
      )}

      {/* Damage Logs Tab */}
      {subTab === 'damage' && (
        <div className="space-y-3">
          <div className="bg-white border border-[#E5E1D8] rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="relative flex-1 min-w-[200px] sm:max-w-xs">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={damageSearch}
                onChange={(e) => setDamageSearch(e.target.value)}
                placeholder="بحث باسم الصنف، المُسجِّل، أو سبب التلف..."
                className="w-full pr-9 pl-8 py-1.5 bg-[#FAF8F3] border border-[#D8D3C8] rounded-lg text-xs text-[#132238] focus:outline-none focus:border-[#132238]"
              />
              {damageSearch && (
                <button
                  type="button"
                  onClick={() => setDamageSearch('')}
                  className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#132238] p-0.5 cursor-pointer"
                  aria-label="مسح البحث"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <span className="text-xs text-slate-500 font-mono-num">
              عدد السجلات: {filteredDamageLogs.length}
            </span>
          </div>

        <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
          {isAdmin && (
            <div className="px-5 py-3 bg-[#FAF8F3] border-b border-[#E5E1D8] flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="text-slate-600">
                تُحتسب القطع الهالكة بسعر الجملة وتُخصم مباشرة من صافي المكسب فقط (لا تُخصم من إجمالي المبيعات)
              </span>
              <span className="font-bold text-red-700 font-mono-num">
                إجمالي تكلفة الهالك: {formatMoney(totalDamageCostAdmin, 'ج.م')}
              </span>
            </div>
          )}

          {filteredDamageLogs.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm text-slate-500">
                {damageSearch ? 'لا توجد سجلات هالك مطابقة للبحث.' : 'لا توجد قطع تالفة أو هالكة مسجلة.'}
              </p>
              {damageSearch ? (
                <button
                  type="button"
                  onClick={() => setDamageSearch('')}
                  className="px-3.5 py-1.5 rounded-lg bg-[#132238] text-white text-xs font-semibold cursor-pointer"
                >
                  مسح البحث
                </button>
              ) : canDamage && (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => openCameraScanner('damage')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold rounded-lg cursor-pointer"
                  >
                    <ScanBarcode className="w-4 h-4" />
                    مسح باركود لتسجيل هالك
                  </button>
                  <button
                    type="button"
                    onClick={openDamageModal}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-lg cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    تسجيل هالك جديد
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-sm text-right">
                  <thead>
                    <tr className="border-b border-[#E5E1D8] bg-[#FAF8F3] text-xs text-slate-600">
                      <th className="py-3 px-4 font-semibold">الصنف</th>
                      <th className="py-3 px-4 font-semibold">الكمية</th>
                      {isAdmin && <th className="py-3 px-4 font-semibold">العملة</th>}
                      {isAdmin && <th className="py-3 px-4 font-semibold">سعر الجملة</th>}
                      {isAdmin && <th className="py-3 px-4 font-semibold">إجمالي التكلفة</th>}
                      <th className="py-3 px-4 font-semibold">المُسجِّل</th>
                      <th className="py-3 px-4 font-semibold">السبب</th>
                      <th className="py-3 px-4 font-semibold">التاريخ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EDE6]">
                    {filteredDamageLogs.map((d) => (
                      <tr key={d.id} className="hover:bg-[#FAF8F3]">
                        <td className="py-3 px-4 font-semibold text-[#132238]">{d.product_name_snapshot}</td>
                        <td className="py-3 px-4 font-mono-num font-bold text-red-700">{d.quantity}</td>
                        {isAdmin && 'currency_name' in d && <td className="py-3 px-4">{d.currency_name}</td>}
                        {isAdmin && 'unit_wholesale_price_snapshot' in d && (
                          <td className="py-3 px-4 font-mono-num">
                            {formatMoney(d.unit_wholesale_price_snapshot, 'ج.م')}
                          </td>
                        )}
                        {isAdmin && 'total_wholesale_cost' in d && (
                          <td className="py-3 px-4 font-mono-num font-bold text-red-700">
                            {formatMoney(d.total_wholesale_cost, 'ج.م')}
                          </td>
                        )}
                        <td className="py-3 px-4 text-slate-700">{d.reporter_name}</td>
                        <td className="py-3 px-4 text-slate-700">{d.reason}</td>
                        <td className="py-3 px-4 text-xs text-slate-500 font-mono-num">{formatDateTime(d.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="md:hidden divide-y divide-[#F0EDE6]">
                {filteredDamageLogs.map((d) => (
                  <div key={d.id} className="p-4 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-sm text-[#132238]">{d.product_name_snapshot}</span>
                      <span className="font-mono-num font-bold text-red-700">{d.quantity} قطعة</span>
                    </div>
                    <div className="text-slate-600">
                      المُسجِّل: {d.reporter_name} · <span className="font-mono-num">{formatDateTime(d.created_at)}</span>
                    </div>
                    <div className="text-slate-700">السبب: {d.reason}</div>
                    {isAdmin && 'total_wholesale_cost' in d && (
                      <div className="font-mono-num font-bold text-red-700">
                        التكلفة (جملة): {formatMoney(d.total_wholesale_cost, 'ج.م')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
        </div>
      )}

      {/* Create Return Request Modal (Mobile keyboard-responsive) */}
      {returnModalOpen && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] overflow-hidden max-h-[92dvh] flex flex-col my-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#E5E1D8] shrink-0">
              <h3 className="text-base font-bold text-[#132238]">تسجيل طلب استرجاع قطعة</h3>
              <button
                type="button"
                onClick={() => setReturnModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {returnableInvoices.length === 0 ? (
              <div className="p-6 text-center space-y-4">
                <p className="text-sm text-slate-600">
                  لا توجد فواتير تحتوي على أصناف متاحة للاسترجاع حالياً.
                </p>
                <button
                  type="button"
                  onClick={() => setReturnModalOpen(false)}
                  className="px-4 py-2 bg-[#132238] text-white rounded-lg text-xs font-bold cursor-pointer"
                >
                  إغلاق
                </button>
              </div>
            ) : (
              <form onSubmit={handleCreateReturn} className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4 pb-8">
                {/* Quick Barcode Scan Bar inside Return Modal */}
                <div className="p-3 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#132238] flex items-center gap-1.5">
                      <ScanBarcode className="w-4 h-4 text-[#C89B3C]" />
                      مسح باركود القطعة لتحديدها تلقائياً
                    </span>
                    <button
                      type="button"
                      onClick={() => openCameraScanner('return')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold rounded-lg cursor-pointer shrink-0"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      مسح بالكاميرا
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={returnBarcodeInput}
                      onChange={(e) => {
                        const val = e.target.value;
                        setReturnBarcodeInput(val);
                        const clean = val.trim().toLowerCase();
                        if (clean.length >= 6) {
                          const exact = products.find(
                            (p) => p.barcode && p.barcode.trim().toLowerCase() === clean
                          );
                          if (exact) {
                            handleReturnBarcodeScan(val);
                          }
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleReturnBarcodeScan(returnBarcodeInput);
                        }
                      }}
                      placeholder="امسح الباركود بالسكانر أو اكتبه واضغط Enter..."
                      className="flex-1 px-3 py-2 bg-white border border-[#D8D3C8] rounded-lg text-base sm:text-xs font-mono-num focus:outline-none focus:border-[#132238]"
                    />
                    <button
                      type="button"
                      onClick={() => handleReturnBarcodeScan(returnBarcodeInput)}
                      className="px-3 py-2 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg cursor-pointer shrink-0"
                    >
                      بحث
                    </button>
                  </div>

                  {returnScanFeedback && (
                    <div
                      className={`px-2.5 py-2 rounded-lg text-xs font-semibold flex items-center justify-between gap-2 ${
                        returnScanFeedback.type === 'success'
                          ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                          : 'bg-red-50 border border-red-200 text-red-700'
                      }`}
                    >
                      <span>{returnScanFeedback.text}</span>
                      {returnScanProduct && (
                        <button
                          type="button"
                          onClick={() => {
                            setReturnScanProduct(null);
                            setReturnScanFeedback(null);
                          }}
                          className="text-[11px] underline text-slate-600 hover:text-[#132238] shrink-0 cursor-pointer"
                        >
                          كل الفواتير
                        </button>
                      )}
                    </div>
                  )}

                  {returnScanProduct && modalReturnInvoices.length > 1 && (
                    <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                      وُجد الصنف في {modalReturnInvoices.length} فواتير متاحة للاسترجاع (تم تحديد أحدث فاتورة ويمكنك التبديل من القائمة).
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">
                    {returnScanProduct ? `الفواتير التي تحتوي على "${returnScanProduct.name}"` : 'اختر الفاتورة'}
                  </label>
                  <select
                    required
                    value={selectedInvoiceId}
                    onChange={(e) => {
                      const invId = e.target.value;
                      setSelectedInvoiceId(invId);
                      const inv = modalReturnInvoices.find((x) => String(x.id) === invId);
                      if (returnScanProduct && inv) {
                        const targetName = returnScanProduct.name.trim().toLowerCase();
                        const matchedItem = inv.availableItems.find(
                          (it) =>
                            it.product_id === returnScanProduct.id ||
                            it.product_name_snapshot.trim().toLowerCase() === targetName
                        );
                        setSelectedItemId(String(matchedItem?.id ?? inv.availableItems[0]?.id ?? ''));
                      } else {
                        setSelectedItemId(String(inv?.availableItems[0]?.id ?? ''));
                      }
                      setReturnQty('1');
                    }}
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm bg-white focus:outline-none focus:border-[#132238]"
                  >
                    {modalReturnInvoices.map((inv) => (
                      <option key={inv.id} value={inv.id}>
                        فاتورة #{inv.invoice_number} — {inv.seller_name} ({formatMoney(inv.net_total, inv.currency_symbol)})
                      </option>
                    ))}
                  </select>
                </div>

                {selectedInvoice && (
                  <div>
                    <label className="block text-xs font-semibold text-[#132238] mb-1">
                      اختر الصنف المطلوب استرجاعه
                    </label>
                    <select
                      required
                      value={selectedItemId}
                      onChange={(e) => {
                        setSelectedItemId(e.target.value);
                        setReturnQty('1');
                      }}
                      className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm bg-white focus:outline-none focus:border-[#132238]"
                    >
                      {selectedInvoice.availableItems.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.product_name_snapshot} — المتاح للاسترجاع: {it.availableToReturn} قطعة (
                          {formatMoney(it.unit_sell_price, it.currency_symbol)})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {selectedItem && (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-[#132238] mb-1">
                        الكمية المطلوب استرجاعها (الحد الأقصى: {selectedItem.availableToReturn})
                      </label>
                      <SmartNumberInput
                        min="1"
                        max={selectedItem.availableToReturn}
                        required
                        restoreOnBlurIfEmpty={true}
                        value={returnQty}
                        onValueChange={setReturnQty}
                        className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num focus:outline-none focus:border-[#132238]"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-[#132238] mb-1">سبب الاسترجاع</label>
                      <textarea
                        required
                        rows={3}
                        value={returnReason}
                        onChange={(e) => setReturnReason(e.target.value)}
                        placeholder="مثال: العميل غير رأيه — يريد مقاس أو لون آخر"
                        className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:border-[#132238]"
                      />
                    </div>
                  </>
                )}

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setReturnModalOpen(false)}
                    className="px-4 py-2.5 border border-[#D8D3C8] rounded-lg text-xs font-semibold cursor-pointer"
                  >
                    إلغاء
                  </button>
                  <button
                    type="submit"
                    disabled={submittingReturn || !selectedItem}
                    className="px-4 py-2.5 bg-[#132238] text-white rounded-lg text-xs font-bold disabled:opacity-50 cursor-pointer"
                  >
                    {submittingReturn ? 'جاري الإرسال...' : 'إرسال طلب الاسترجاع'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Record Damage Modal (Mobile keyboard-responsive) */}
      {damageModalOpen && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] overflow-hidden max-h-[92dvh] flex flex-col my-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#E5E1D8] shrink-0">
              <div className="flex items-center gap-2 text-red-700">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="text-base font-bold">تسجيل قطعة تالفة / مكسورة (هالك)</h3>
              </div>
              <button
                type="button"
                onClick={() => setDamageModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateDamage} className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4 pb-8">
              {/* Quick Barcode Scan Bar inside Damage Modal */}
              <div className="p-3 rounded-xl bg-red-50/50 border border-red-200/80 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#132238] flex items-center gap-1.5">
                    <ScanBarcode className="w-4 h-4 text-red-600" />
                    مسح باركود القطعة التالفة تلقائياً
                  </span>
                  <button
                    type="button"
                    onClick={() => openCameraScanner('damage')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold rounded-lg cursor-pointer shrink-0"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    مسح بالكاميرا
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={damageBarcodeInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDamageBarcodeInput(val);
                      const clean = val.trim().toLowerCase();
                      if (clean.length >= 6) {
                        const exact = products.find(
                          (p) => p.barcode && p.barcode.trim().toLowerCase() === clean
                        );
                        if (exact) {
                          handleDamageBarcodeScan(val);
                        }
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleDamageBarcodeScan(damageBarcodeInput);
                      }
                    }}
                    placeholder="امسح الباركود بالسكانر أو اكتبه واضغط Enter..."
                    className="flex-1 px-3 py-2 bg-white border border-[#D8D3C8] rounded-lg text-base sm:text-xs font-mono-num focus:outline-none focus:border-[#132238]"
                  />
                  <button
                    type="button"
                    onClick={() => handleDamageBarcodeScan(damageBarcodeInput)}
                    className="px-3 py-2 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg cursor-pointer shrink-0"
                  >
                    تحديد
                  </button>
                </div>

                {damageScanFeedback && (
                  <div
                    className={`px-2.5 py-2 rounded-lg text-xs font-semibold ${
                      damageScanFeedback.type === 'success'
                        ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                        : 'bg-red-50 border border-red-200 text-red-700'
                    }`}
                  >
                    {damageScanFeedback.text}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#132238] mb-1">الصنف</label>
                <select
                  required
                  value={damageProductId}
                  onChange={(e) => setDamageProductId(e.target.value)}
                  className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm bg-white focus:outline-none focus:border-[#132238]"
                >
                  <option value="">اختر الصنف...</option>
                  {products
                    .filter((p) => (p.stock_quantity !== null ? p.stock_quantity > 0 : Boolean(p.in_stock)))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} {p.stock_quantity !== null ? `(المتاح: ${p.stock_quantity})` : ''}
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#132238] mb-1">الكمية التالفة</label>
                <SmartNumberInput
                  min="1"
                  required
                  restoreOnBlurIfEmpty={true}
                  value={damageQty}
                  onValueChange={setDamageQty}
                  className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num focus:outline-none focus:border-[#132238]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#132238] mb-1">السبب</label>
                <textarea
                  required
                  rows={3}
                  value={damageReason}
                  onChange={(e) => setDamageReason(e.target.value)}
                  placeholder="مثال: سقطت من الرف أثناء العرض"
                  className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:border-[#132238]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDamageModalOpen(false)}
                  className="px-4 py-2.5 border border-[#D8D3C8] rounded-lg text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={submittingDamage}
                  className="px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-bold cursor-pointer"
                >
                  {submittingDamage ? 'جاري التسجيل...' : 'تأكيد تسجيل الهالك'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <BarcodeScannerModal
        open={scannerMode !== null}
        title={scannerMode === 'damage' ? 'مسح باركود القطعة التالفة (الهالك)' : 'مسح باركود القطعة للاسترجاع'}
        description={
          scannerMode === 'damage'
            ? 'وجّه الكاميرا نحو باركود القطعة ليتم تحديد الصنف تلقائياً في سجل الهالك.'
            : 'وجّه الكاميرا نحو باركود القطعة لتحديد الفاتورة والصنف تلقائياً وتجهيز طلب الاسترجاع.'
        }
        lastMatchText={scanMatchText}
        lastErrorText={scanErrorText}
        onScanCode={(code) => {
          if (scannerMode === 'damage') {
            handleDamageBarcodeScan(code, true);
          } else if (scannerMode === 'return') {
            handleReturnBarcodeScan(code, true);
          }
        }}
        onClose={() => setScannerMode(null)}
      />
    </div>
  );
};

