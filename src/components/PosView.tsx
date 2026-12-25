import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Camera, CheckCircle2, FileDown, Minus, Plus, Printer, QrCode, RotateCcw, Search, ShoppingBag, Trash2, X } from 'lucide-react';
import { apiFetch, formatMoney } from '../api.ts';
import { downloadSalesInvoicePdf, printSalesInvoice } from '../utils/invoicePrint.ts';
import { BarcodeScannerModal } from './BarcodeScannerModal.tsx';
import { SmartNumberInput } from './SmartNumberInput.tsx';
import { matchesCategory, matchesSearch, normalizeExactCode } from '../utils/search.ts';
import type { Invoice, ProductAdmin, ProductSeller, PublicUser } from '../types.ts';

interface PosViewProps {
  user: PublicUser;
  bazaarName?: string;
  products: (ProductAdmin | ProductSeller)[];
  nextInvoiceNumber: number;
  onRefresh: () => Promise<void>;
  onOpenReturns: () => void;
  onOpenDamage: () => void;
}

interface CartItem {
  product: ProductAdmin | ProductSeller;
  quantity: number;
  quantityText: string;
  unitSellPrice: string;
}

interface LastScannedInfo {
  product: ProductAdmin | ProductSeller;
  addedToCart: boolean;
  qtyInCart: number;
  outOfStock: boolean;
  blockedByPermission: boolean;
  hitStockLimit: boolean;
}

function normalizePosDigits(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

const CURRENCY_CHOICES = [
  { id: 'جنيه مصري', label: 'جنيه مصري', symbol: 'ج.م' },
  { id: 'دولار', label: 'دولار أمريكي', symbol: '$' },
  { id: 'يورو', label: 'يورو', symbol: '€' },
  { id: 'عملة أخرى', label: 'عملة أخرى', symbol: '' },
] as const;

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
    // ignore audio block
  }
}

export const PosView: React.FC<PosViewProps> = ({
  user,
  bazaarName,
  products,
  nextInvoiceNumber,
  onRefresh,
  onOpenReturns,
  onOpenDamage,
}) => {
  const [search, setSearch] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanMatchText, setScanMatchText] = useState<string | null>(null);
  const [scanErrorText, setScanErrorText] = useState<string | null>(null);
  const [lastScannedInfo, setLastScannedInfo] = useState<LastScannedInfo | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [currencyChoice, setCurrencyChoice] = useState<string>('جنيه مصري');
  const [customCurrencyName, setCustomCurrencyName] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [activeProductId, setActiveProductId] = useState<number | null>(null);
  const [justAddedId, setJustAddedId] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [lastSavedInvoice, setLastSavedInvoice] = useState<Invoice | null>(null);
  const justAddedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (justAddedTimerRef.current) clearTimeout(justAddedTimerRef.current);
    };
  }, []);

  const canSell = user.role !== 'SELLER' || user.custom_permissions.can_sell;
  const canReturn = user.role !== 'SELLER' || user.custom_permissions.can_request_return;
  const canDamage = user.role !== 'SELLER' || user.custom_permissions.can_report_damage;
  const invoicePrintOpts = useMemo(
    () => ({
      bazaarName,
      language: (user.role === 'SELLER' ? 'en' : 'ar') as 'en' | 'ar',
    }),
    [bazaarName, user.role]
  );

  const activeCurrency = useMemo(() => {
    if (currencyChoice === 'جنيه مصري') return { name: 'جنيه مصري', symbol: 'ج.م' };
    if (currencyChoice === 'دولار') return { name: 'دولار', symbol: '$' };
    if (currencyChoice === 'يورو') return { name: 'يورو', symbol: '€' };
    const cleanCustom = customCurrencyName.replace(/[0-9٠-٩]/g, '').trim();
    return { name: cleanCustom || 'عملة أخرى', symbol: cleanCustom || 'عملة' };
  }, [currencyChoice, customCurrencyName]);

  const availableCategories = useMemo(() => {
    const set = new Set<string>();
    for (const p of products) {
      set.add((p.category || 'عام').trim() || 'عام');
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [products]);

  useEffect(() => {
    if (categoryFilter !== 'ALL' && !availableCategories.some((c) => matchesCategory(categoryFilter, c))) {
      setCategoryFilter('ALL');
    }
  }, [availableCategories, categoryFilter]);

  const filteredProducts = useMemo(() => {
    return products.filter((p) => {
      const cat = (p.category || 'عام').trim() || 'عام';
      if (!matchesCategory(categoryFilter, cat)) return false;
      return matchesSearch(search, p.name, p.sku, p.barcode, cat);
    });
  }, [products, search, categoryFilter]);

  const addToCart = useCallback(
    (product: ProductAdmin | ProductSeller, showToast = true) => {
      const outOfStock = product.stock_quantity !== null ? product.stock_quantity <= 0 : !product.in_stock;
      if (!canSell || outOfStock) return;
      setActiveProductId(product.id);
      let hitLimit = false;
      let nextQtyAdded = 1;
      setCart((prev) => {
        const idx = prev.findIndex((c) => c.product.id === product.id);
        if (idx >= 0) {
          const existing = prev[idx];
          if (product.stock_quantity !== null && existing.quantity >= product.stock_quantity) {
            hitLimit = true;
            return prev;
          }
          const copy = [...prev];
          const nextQty = existing.quantity + 1;
          nextQtyAdded = nextQty;
          copy[idx] = { ...existing, quantity: nextQty, quantityText: String(nextQty) };
          return copy;
        }
        const defaultPrice = currencyChoice === 'جنيه مصري' ? String(product.min_selling_price || '') : '';
        return [...prev, { product, quantity: 1, quantityText: '1', unitSellPrice: defaultPrice }];
      });

      if (hitLimit) {
        setFeedback({
          type: 'error',
          text: `وصلت للحد الأقصى المتاح في المخزون من "${product.name}" (${product.stock_quantity} قطعة)`,
        });
        return;
      }

      setJustAddedId(product.id);
      if (justAddedTimerRef.current) clearTimeout(justAddedTimerRef.current);
      justAddedTimerRef.current = setTimeout(() => setJustAddedId(null), 900);

      if (showToast) {
        setFeedback({
          type: 'success',
          text: `✓ تمت إضافة "${product.name}" إلى سلة البيع (الكمية في السلة: ${nextQtyAdded})`,
        });
      }
    },
    [canSell, currencyChoice]
  );

  const handleScannedCode = useCallback(
    (rawCode: string) => {
      const clean = normalizeExactCode(rawCode);
      if (!clean) return;

      const matched = products.find(
        (p) =>
          (p.barcode && normalizeExactCode(p.barcode) === clean) ||
          (p.sku && normalizeExactCode(p.sku) === clean)
      );

      if (!matched) {
        playScanBeep(false);
        const msg = `لم يتم العثور على صنف بالباركود أو رمز QR: ${rawCode}`;
        setLastScannedInfo(null);
        setScanMatchText(null);
        setScanErrorText(msg);
        setFeedback({ type: 'error', text: msg });
        return;
      }

      const prevCartItem = cart.find((c) => c.product.id === matched.id);
      const prevQty = prevCartItem?.quantity ?? 0;
      const outOfStock = matched.stock_quantity !== null ? matched.stock_quantity <= 0 : !matched.in_stock;

      if (!canSell) {
        playScanBeep(false);
        const msg = 'ليس لديك صلاحية تنفيذ عمليات البيع';
        setLastScannedInfo({
          product: matched,
          addedToCart: false,
          qtyInCart: prevQty,
          outOfStock,
          blockedByPermission: true,
          hitStockLimit: false,
        });
        setScanMatchText(null);
        setScanErrorText(msg);
        setFeedback({ type: 'error', text: msg });
        return;
      }

      if (outOfStock) {
        playScanBeep(false);
        const msg = `الصنف "${matched.name}" نفد من المخزون`;
        setLastScannedInfo({
          product: matched,
          addedToCart: false,
          qtyInCart: prevQty,
          outOfStock: true,
          blockedByPermission: false,
          hitStockLimit: false,
        });
        setScanMatchText(null);
        setScanErrorText(msg);
        setFeedback({ type: 'error', text: msg });
        return;
      }

      if (matched.stock_quantity !== null && prevQty >= matched.stock_quantity) {
        playScanBeep(false);
        const msg = `وصلت للحد الأقصى المتاح في المخزون من "${matched.name}" (${matched.stock_quantity} قطعة)`;
        setLastScannedInfo({
          product: matched,
          addedToCart: false,
          qtyInCart: prevQty,
          outOfStock: false,
          blockedByPermission: false,
          hitStockLimit: true,
        });
        setScanMatchText(null);
        setScanErrorText(msg);
        setFeedback({ type: 'error', text: msg });
        return;
      }

      addToCart(matched, false);
      playScanBeep(true);
      const nextQty = prevQty + 1;
      setLastScannedInfo({
        product: matched,
        addedToCart: true,
        qtyInCart: nextQty,
        outOfStock: false,
        blockedByPermission: false,
        hitStockLimit: false,
      });
      const okMsg = `تمت إضافة "${matched.name}" للسلة${currencyChoice === 'جنيه مصري' && matched.min_selling_price > 0 ? ` (${formatMoney(matched.min_selling_price, 'ج.م')})` : ''}`;
      setScanErrorText(null);
      setScanMatchText(okMsg);
      setFeedback({ type: 'success', text: okMsg });
    },
    [products, cart, canSell, addToCart, currencyChoice]
  );

  // Global USB/Bluetooth hardware barcode scanner listener (keyboard-wedge fast input)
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
          handleScannedCode(scanned);
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        wedgeBufferRef.current.value += e.key;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleScannedCode]);

  const updateCartQty = (productId: number, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => {
          if (c.product.id !== productId) return c;
          const nextQty = c.quantity + delta;
          if (nextQty <= 0) return null;
          if (c.product.stock_quantity !== null && nextQty > c.product.stock_quantity) return c;
          return { ...c, quantity: nextQty, quantityText: String(nextQty) };
        })
        .filter((x): x is CartItem => x !== null)
    );
  };

  const handleQtyTextChange = (productId: number, rawInput: string) => {
    const normalized = normalizePosDigits(rawInput).replace(/[^\d]/g, '');
    let exceededMax: number | null = null;
    setCart((prev) =>
      prev.map((c) => {
        if (c.product.id !== productId) return c;
        if (normalized === '') {
          return { ...c, quantityText: '' };
        }
        let parsed = parseInt(normalized, 10);
        if (!Number.isFinite(parsed) || parsed < 1) {
          return { ...c, quantityText: normalized };
        }
        if (c.product.stock_quantity !== null && parsed > c.product.stock_quantity) {
          parsed = Math.max(1, c.product.stock_quantity);
          exceededMax = c.product.stock_quantity;
        }
        return { ...c, quantity: parsed, quantityText: String(parsed) };
      })
    );
    if (exceededMax !== null) {
      setFeedback({
        type: 'error',
        text: `الحد الأقصى المتاح في المخزون هو ${exceededMax} قطعة`,
      });
    }
  };

  const handleQtyBlur = (productId: number) => {
    setCart((prev) =>
      prev.map((c) => {
        if (c.product.id !== productId) return c;
        const parsed = parseInt(normalizePosDigits(c.quantityText), 10);
        const safeQty =
          !Number.isFinite(parsed) || parsed < 1
            ? Math.max(1, c.quantity || 1)
            : c.product.stock_quantity !== null
              ? Math.min(parsed, Math.max(1, c.product.stock_quantity))
              : parsed;
        return { ...c, quantity: safeQty, quantityText: String(safeQty) };
      })
    );
  };

  const updateCartPrice = (productId: number, price: string) => {
    setActiveProductId(productId);
    setCart((prev) => prev.map((c) => (c.product.id === productId ? { ...c, unitSellPrice: price } : c)));
  };

  const bumpActivePrice = (delta: number) => {
    if (cart.length === 0) return;
    const targetId =
      activeProductId && cart.some((c) => c.product.id === activeProductId)
        ? activeProductId
        : cart[cart.length - 1].product.id;
    setCart((prev) =>
      prev.map((c) => {
        if (c.product.id !== targetId) return c;
        const current = Number(c.unitSellPrice) || 0;
        return { ...c, unitSellPrice: String(current + delta) };
      })
    );
  };

  const removeFromCart = (productId: number) => {
    setCart((prev) => prev.filter((c) => c.product.id !== productId));
  };

  const cartTotal = useMemo(
    () =>
      cart.reduce((sum, item) => {
        const p = Number(item.unitSellPrice);
        if (Number.isNaN(p) || p <= 0) return sum;
        return sum + p * item.quantity;
      }, 0),
    [cart]
  );

  const handleCheckout = async () => {
    setFeedback(null);
    if (!canSell) {
      setFeedback({ type: 'error', text: 'ليس لديك صلاحية تنفيذ عمليات البيع' });
      return;
    }
    if (currencyChoice === 'عملة أخرى' && !customCurrencyName.replace(/[0-9٠-٩]/g, '').trim()) {
      setFeedback({ type: 'error', text: 'يرجى كتابة اسم العملة الأخرى (حروف فقط بدون أرقام)' });
      return;
    }
    if (cart.length === 0) {
      setFeedback({ type: 'error', text: 'السلة فارغة' });
      return;
    }

    for (const item of cart) {
      const price = Number(item.unitSellPrice);
      if (Number.isNaN(price) || price <= 0) {
        setFeedback({ type: 'error', text: `أدخل السعر الفعلي لصنف "${item.product.name}"` });
        return;
      }
      if (currencyChoice === 'جنيه مصري' && price < item.product.min_selling_price) {
        setFeedback({
          type: 'error',
          text: `ممنوع البيع بالخسارة: سعر "${item.product.name}" (${price} ج.م) أقل من الحد الأدنى للبيع (${item.product.min_selling_price} ج.م)`,
        });
        return;
      }
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{ invoice_id: number; invoice_number: number; invoice?: Invoice | null }>('/api/invoices', {
        method: 'POST',
        body: JSON.stringify({
          currency_choice: currencyChoice,
          custom_currency_name: customCurrencyName,
          items: cart.map((c) => ({
            product_id: c.product.id,
            quantity: c.quantity,
            unit_sell_price: Number(c.unitSellPrice),
          })),
        }),
      });
      setCart([]);
      setActiveProductId(null);
      setLastScannedInfo(null);
      setLastSavedInvoice(res.invoice ?? null);
      setFeedback({
        type: 'success',
        text: `تم حفظ الفاتورة رقم #${res.invoice_number} وخصم الكمية من المخزون بنجاح`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر حفظ الفاتورة' });
    } finally {
      setSubmitting(false);
    }
  };

  const totalCartPieces = useMemo(() => cart.reduce((s, c) => s + c.quantity, 0), [cart]);

  const scrollToCart = () => {
    document.getElementById('pos-cart')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const renderScannedProductCard = (insideModal: boolean) => {
    if (!lastScannedInfo) return null;
    const p = lastScannedInfo.product;
    const liveCartQty = cart.find((c) => c.product.id === p.id)?.quantity ?? lastScannedInfo.qtyInCart;
    const codeLabel = p.barcode || p.sku || '';
    const isWarning = lastScannedInfo.outOfStock || lastScannedInfo.blockedByPermission || lastScannedInfo.hitStockLimit;
    return (
      <div
        className={`rounded-xl border p-3.5 space-y-2.5 ${
          isWarning ? 'bg-amber-50 border-amber-300' : 'bg-[#FAF8F3] border-[#C89B3C]'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#9A7222]">
              <QrCode className="w-3.5 h-3.5 shrink-0" />
              <span>بيانات الصنف الممسوح</span>
            </div>
            <div className="text-sm font-bold text-[#132238] leading-snug break-words">{p.name}</div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
              <span className="px-1.5 py-0.5 rounded bg-white border border-[#E5E1D8]">
                {p.category || 'عام'}
              </span>
              {codeLabel && (
                <span className="font-mono-num text-slate-500 max-w-[200px] truncate" dir="ltr" title={codeLabel}>
                  {codeLabel}
                </span>
              )}
            </div>
          </div>
          {!insideModal && (
            <button
              type="button"
              onClick={() => setLastScannedInfo(null)}
              className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer shrink-0"
              aria-label="إغلاق"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-[#E5E1D8] text-xs">
          <div>
            <div className="text-[11px] text-slate-500">المتاح بالمخزون</div>
            <div
              className={`font-bold font-mono-num ${
                lastScannedInfo.outOfStock ? 'text-red-700' : 'text-emerald-700'
              }`}
            >
              {lastScannedInfo.outOfStock
                ? 'نفد من المخزون'
                : p.stock_quantity !== null
                  ? `${p.stock_quantity} قطعة`
                  : 'متوفر للبيع'}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">الحد الأدنى للبيع</div>
            <div className="font-bold font-mono-num text-[#132238]">
              {formatMoney(p.min_selling_price, 'ج.م')}
            </div>
          </div>
          <div className="col-span-2 sm:col-span-1">
            <div className="text-[11px] text-slate-500">الكمية في السلة</div>
            <div className="font-bold font-mono-num text-[#132238] inline-flex items-center gap-1">
              {lastScannedInfo.addedToCart && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
              <span>{liveCartQty} قطعة</span>
            </div>
          </div>
        </div>

        {liveCartQty > 0 && (
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                if (insideModal) setScannerOpen(false);
                scrollToCart();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg cursor-pointer"
            >
              <ShoppingBag className="w-3.5 h-3.5 text-[#E5BD67]" />
              عرض السلة / إتمام البيع
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className={`space-y-5 ${cart.length > 0 ? 'pb-20 lg:pb-0' : ''}`}>
      {/* Top Action Bar: Currency Selector (Name Only, No Numbers) + Return & Damage Buttons */}
      <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-slate-500 ml-1">نوع العملة:</span>
            {CURRENCY_CHOICES.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => {
                  const prevCurrency = currencyChoice;
                  setCurrencyChoice(c.id);
                  setFeedback(null);
                  if (prevCurrency !== c.id) {
                    setCart((prev) =>
                      prev.map((item) => {
                        if (prevCurrency === 'جنيه مصري' && item.unitSellPrice === String(item.product.min_selling_price || '')) {
                          return { ...item, unitSellPrice: '' };
                        }
                        if (c.id === 'جنيه مصري' && item.unitSellPrice === '') {
                          return { ...item, unitSellPrice: String(item.product.min_selling_price || '') };
                        }
                        return item;
                      })
                    );
                  }
                }}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  currencyChoice === c.id
                    ? 'bg-[#132238] text-white border-[#132238]'
                    : 'bg-[#FAF8F3] text-[#132238] border-[#E5E1D8] hover:border-[#C89B3C]'
                }`}
              >
                {c.id}
              </button>
            ))}
            {currencyChoice === 'عملة أخرى' && (
              <input
                type="text"
                value={customCurrencyName}
                onChange={(e) => setCustomCurrencyName(e.target.value.replace(/[0-9٠-٩]/g, ''))}
                placeholder="اكتب اسم العملة (بدون أرقام)"
                className="px-3 py-2 border border-[#D8D3C8] rounded-lg text-base sm:text-xs w-full sm:w-48 focus:outline-none focus:border-[#132238]"
              />
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canReturn && (
              <button
                type="button"
                onClick={onOpenReturns}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border border-[#E5E1D8] bg-[#FAF8F3] text-[#132238] hover:border-[#C89B3C] cursor-pointer whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                طلب استرجاع قطعة
              </button>
            )}
            {canDamage && (
              <button
                type="button"
                onClick={onOpenDamage}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 cursor-pointer whitespace-nowrap shrink-0"
              >
                <AlertCircle className="w-3.5 h-3.5" />
                تسجيل هالك / مكسور
              </button>
            )}
          </div>
        </div>

        {currencyChoice !== 'جنيه مصري' && (
          <div className="text-xs text-slate-600 pt-2 border-t border-[#F0EDE6]">
            ملاحظة: يتم البيع بعملة <strong>{activeCurrency.name}</strong> بشكل مستقل تماماً دون تحويل أسعار صرف، والحد الأدنى الظاهر على الأصناف مرجعي بالجنيه المصري.
          </div>
        )}
      </div>

      {/* Mobile Feedback Toast & Sticky Cart Bar (always reachable when tapping cards on phone) */}
      {feedback && (
        <div
          className={`lg:hidden p-3 rounded-xl text-xs font-semibold border flex flex-wrap items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          <span>{feedback.text}</span>
          <div className="flex items-center gap-2 shrink-0">
            {lastSavedInvoice && feedback.type === 'success' && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    void printSalesInvoice(lastSavedInvoice, invoicePrintOpts).catch((err) =>
                      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر الطباعة' })
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#132238] text-white text-[11px] font-bold cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5 text-[#E5BD67]" />
                  طباعة #{lastSavedInvoice.invoice_number}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void downloadSalesInvoicePdf(lastSavedInvoice, invoicePrintOpts).catch((err) =>
                      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر تحميل PDF' })
                    )
                  }
                  className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white border border-[#D8D3C8] text-[#132238] text-[11px] font-bold cursor-pointer"
                >
                  <FileDown className="w-3.5 h-3.5 text-[#C89B3C]" />
                  PDF
                </button>
              </div>
            )}
            {cart.length > 0 && feedback.type === 'success' && (
              <button
                type="button"
                onClick={scrollToCart}
                className="px-2.5 py-1.5 rounded-lg bg-[#132238] text-white text-[11px] font-bold cursor-pointer"
              >
                عرض السلة
              </button>
            )}
          </div>
        </div>
      )}

      {cart.length > 0 && (
        <button
          type="button"
          onClick={scrollToCart}
          className="lg:hidden fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-3 right-3 z-30 flex items-center justify-between gap-3 bg-[#132238] text-white rounded-xl px-4 py-3 text-xs font-bold shadow-lg border border-[#C89B3C]/60 cursor-pointer"
        >
          <span className="flex items-center gap-2 min-w-0 truncate">
            <ShoppingBag className="w-4 h-4 text-[#E5BD67] shrink-0" />
            <span className="truncate">
              السلة ({totalCartPieces} قطعة) — فاتورة #{nextInvoiceNumber}
            </span>
          </span>
          <span className="font-mono-num text-[#E5BD67] shrink-0">
            {formatMoney(cartTotal, activeCurrency.symbol)} · إتمام البيع ↓
          </span>
        </button>
      )}

      {/* Main Split: Products Grid + Active Cart */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Products Selector */}
        <div className="lg:col-span-7 xl:col-span-8 bg-white border border-[#E5E1D8] rounded-xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-bold text-[#132238]">الأصناف المتاحة (المخزون بالأرقام والحد الأدنى للبيع)</h2>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="px-3 py-2 border border-[#D8D3C8] rounded-lg text-sm sm:text-xs bg-white text-[#132238] focus:outline-none focus:border-[#132238]"
              >
                <option value="ALL">كل الفئات</option>
                {availableCategories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
              <div className="relative flex-1 sm:w-56">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="بحث بالاسم أو الكود أو الباركود..."
                  className="w-full pr-9 pl-8 py-2 border border-[#D8D3C8] rounded-lg text-base sm:text-xs focus:outline-none focus:border-[#132238]"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#132238] p-0.5 cursor-pointer"
                    aria-label="مسح البحث"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setScanMatchText(null);
                  setScanErrorText(null);
                  setLastScannedInfo(null);
                  setScannerOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold rounded-lg cursor-pointer shrink-0"
              >
                <Camera className="w-4 h-4" />
                مسح باركود / QR
              </button>
            </div>
          </div>

          {!scannerOpen && lastScannedInfo && renderScannedProductCard(false)}

          {filteredProducts.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500">
              لا توجد أصناف مطابقة للبحث. أضف أصنافاً من إدارة المخزون أولاً.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {filteredProducts.map((p) => {
                const outOfStock = p.stock_quantity !== null ? p.stock_quantity <= 0 : !p.in_stock;
                const isLow = p.stock_quantity !== null && p.stock_quantity > 0 && p.stock_quantity <= p.low_stock_alert;
                const inCartItem = cart.find((c) => c.product.id === p.id);
                const isJustAdded = justAddedId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={outOfStock || !canSell}
                    onClick={() => addToCart(p, true)}
                    className={`text-right p-4 rounded-xl border transition-all flex flex-col justify-between gap-3 touch-manipulation active:scale-[0.99] ${
                      outOfStock || !canSell
                        ? 'bg-slate-50 border-slate-200 opacity-60 cursor-not-allowed'
                        : isJustAdded
                          ? 'bg-emerald-50 border-emerald-500 shadow-sm cursor-pointer'
                          : inCartItem
                            ? 'bg-[#FAF8F3] border-[#132238] cursor-pointer'
                            : 'bg-[#FAF8F3] border-[#E5E1D8] hover:border-[#132238] cursor-pointer'
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-bold text-[#132238] leading-snug">{p.name}</h3>
                        {p.sku && <span className="text-xs text-slate-500 font-mono-num shrink-0">{p.sku}</span>}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-1.5 mt-2">
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-white border border-[#E5E1D8] text-slate-600">
                          {p.category || 'عام'}
                        </span>
                        <span className="text-xs text-slate-600 font-mono-num">
                          أقل بيع: {formatMoney(p.min_selling_price, 'ج.م')}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-[#E5E1D8]">
                      <span
                        className={`text-xs font-bold font-mono-num ${
                          outOfStock ? 'text-red-700' : isLow ? 'text-amber-700' : 'text-emerald-700'
                        }`}
                      >
                        {outOfStock
                          ? 'نفد المخزون'
                          : p.stock_quantity !== null
                            ? `المخزون: ${p.stock_quantity} قطعة`
                            : 'متوفر للبيع'}
                      </span>
                      {!outOfStock && canSell && (
                        <span
                          className={`text-xs font-bold inline-flex items-center gap-1 ${
                            isJustAdded ? 'text-emerald-700' : 'text-[#132238]'
                          }`}
                        >
                          {isJustAdded ? (
                            <span>✓ تمت الإضافة ({inCartItem?.quantity ?? 1})</span>
                          ) : inCartItem ? (
                            <>
                              <Plus className="w-3.5 h-3.5" />
                              <span>في السلة ({inCartItem.quantity})</span>
                            </>
                          ) : (
                            <>
                              <Plus className="w-3.5 h-3.5" />
                              <span>إضافة للسلة</span>
                            </>
                          )}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Active Invoice Cart */}
        <div id="pos-cart" className="lg:col-span-5 xl:col-span-4 lg:sticky lg:top-20 bg-white border border-[#E5E1D8] rounded-xl p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-[#E5E1D8]">
            <div className="flex items-center gap-2">
              <ShoppingBag className="w-5 h-5 text-[#C89B3C]" />
              <div>
                <h2 className="text-base font-bold text-[#132238]">سلة البيع الحالية</h2>
                <div className="text-[11px] text-slate-500 font-mono-num">فاتورة #{nextInvoiceNumber}</div>
              </div>
            </div>
            <span className="text-xs font-semibold text-slate-600">العملة: {activeCurrency.name}</span>
          </div>

          {feedback && (
            <div
              className={`p-3 rounded-lg text-xs font-medium border space-y-2 ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              <div>{feedback.text}</div>
              {lastSavedInvoice && feedback.type === 'success' && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void printSalesInvoice(lastSavedInvoice, invoicePrintOpts).catch((err) =>
                        setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر الطباعة' })
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5 text-[#E5BD67]" />
                    طباعة الفاتورة #{lastSavedInvoice.invoice_number}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void downloadSalesInvoicePdf(lastSavedInvoice, invoicePrintOpts).catch((err) =>
                        setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر تحميل PDF' })
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#D8D3C8] hover:border-[#132238] text-[#132238] text-xs font-bold cursor-pointer"
                  >
                    <FileDown className="w-3.5 h-3.5 text-[#C89B3C]" />
                    حفظ PDF
                  </button>
                </div>
              )}
            </div>
          )}

          {!canSell ? (
            <div className="py-8 text-center text-sm text-red-700">
              تم إيقاف صلاحية تسجيل المبيعات لهذا الحساب من قِبل الإدارة.
            </div>
          ) : cart.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500 space-y-3">
              <div>اختر الأصناف من القائمة لإضافتها إلى الفاتورة.</div>
              {lastSavedInvoice && (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void printSalesInvoice(lastSavedInvoice, invoicePrintOpts).catch((err) =>
                        setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر الطباعة' })
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#FAF8F3] border border-[#D8D3C8] hover:border-[#132238] text-xs font-bold text-[#132238] cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5 text-[#C89B3C]" />
                    إعادة طباعة آخر فاتورة (#{lastSavedInvoice.invoice_number})
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void downloadSalesInvoicePdf(lastSavedInvoice, invoicePrintOpts).catch((err) =>
                        setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر تحميل PDF' })
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-[#D8D3C8] hover:border-[#132238] text-xs font-bold text-[#132238] cursor-pointer"
                  >
                    <FileDown className="w-3.5 h-3.5 text-[#C89B3C]" />
                    PDF
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {cart.map((item) => {
                const enteredPrice = Number(item.unitSellPrice);
                const belowMin =
                  currencyChoice === 'جنيه مصري' &&
                  item.unitSellPrice !== '' &&
                  !Number.isNaN(enteredPrice) &&
                  enteredPrice < item.product.min_selling_price;
                const isSelected = activeProductId === item.product.id;

                return (
                  <div
                    key={item.product.id}
                    onClick={() => setActiveProductId(item.product.id)}
                    className={`p-3 rounded-lg bg-[#FAF8F3] border space-y-2.5 transition-colors ${
                      isSelected ? 'border-[#132238]' : 'border-[#E5E1D8]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-bold text-[#132238]">{item.product.name}</div>
                        <div className="text-xs text-slate-500 font-mono-num">
                          {item.product.stock_quantity !== null ? `المتاح: ${item.product.stock_quantity} · ` : ''}
                          أقل بيع: {formatMoney(item.product.min_selling_price, 'ج.م')}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeFromCart(item.product.id);
                        }}
                        className="text-slate-400 hover:text-red-600 p-1 cursor-pointer"
                        title="حذف من السلة"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-2 items-center">
                      <div>
                        <label className="block text-[11px] text-slate-500 mb-1">الكمية (اكتب الرقم أو +/-)</label>
                        <div className="flex items-center border border-[#D8D3C8] bg-white rounded-lg overflow-hidden focus-within:border-[#132238]">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              updateCartQty(item.product.id, -1);
                            }}
                            className="px-2.5 py-2 text-slate-600 hover:bg-slate-100 cursor-pointer shrink-0"
                            aria-label="إنقاص الكمية"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <input
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9٠-٩]*"
                            value={item.quantityText}
                            onClick={(e) => e.stopPropagation()}
                            onFocus={(e) => e.currentTarget.select()}
                            onChange={(e) => handleQtyTextChange(item.product.id, e.target.value)}
                            onBlur={() => handleQtyBlur(item.product.id)}
                            aria-label={`كمية ${item.product.name}`}
                            className="w-full min-w-0 text-center text-base sm:text-xs font-bold font-mono-num text-[#132238] py-1.5 bg-transparent focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              updateCartQty(item.product.id, 1);
                            }}
                            className="px-2.5 py-2 text-slate-600 hover:bg-slate-100 cursor-pointer shrink-0"
                            aria-label="زيادة الكمية"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="block text-[11px] text-slate-500 mb-1">
                          سعر القطعة ({activeCurrency.symbol})
                        </label>
                        <SmartNumberInput
                          min="0"
                          step="any"
                          restoreOnBlurIfEmpty={true}
                          value={item.unitSellPrice}
                          onValueChange={(val) => updateCartPrice(item.product.id, val)}
                          placeholder="0"
                          className={`w-full px-2.5 py-1.5 border rounded-lg text-base sm:text-xs font-mono-num bg-white focus:outline-none ${
                            belowMin ? 'border-red-500 text-red-700' : 'border-[#D8D3C8] focus:border-[#132238]'
                          }`}
                        />
                      </div>
                    </div>
                    {belowMin && (
                      <div className="text-[11px] text-red-700 font-medium">
                        أقل من الحد الأدنى للبيع ({formatMoney(item.product.min_selling_price, 'ج.م')})
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Quick Price Adjustment Buttons (SRS Figure 2) */}
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#F0EDE6]">
                <span className="text-xs text-slate-500">تعديل سريع للسعر:</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => bumpActivePrice(50)}
                    className="px-2.5 py-1 bg-[#FAF8F3] border border-[#D8D3C8] hover:border-[#132238] rounded-md text-xs font-mono-num font-semibold text-[#132238] cursor-pointer"
                  >
                    +50
                  </button>
                  <button
                    type="button"
                    onClick={() => bumpActivePrice(100)}
                    className="px-2.5 py-1 bg-[#FAF8F3] border border-[#D8D3C8] hover:border-[#132238] rounded-md text-xs font-mono-num font-semibold text-[#132238] cursor-pointer"
                  >
                    +100
                  </button>
                </div>
              </div>

              <div className="pt-3 border-t border-[#E5E1D8] space-y-3">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-600">العملة:</span>
                  <span className="font-bold text-[#132238]">{activeCurrency.name}</span>
                </div>
                <div className="flex items-center justify-between text-base">
                  <span className="font-bold text-[#132238]">السعر الإجمالي:</span>
                  <span className="font-bold text-lg text-[#132238] font-mono-num">
                    {formatMoney(cartTotal, activeCurrency.symbol)}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleCheckout}
                  className="w-full py-3 px-4 bg-[#132238] hover:bg-[#1C3150] text-white text-sm font-bold rounded-xl transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {submitting
                    ? 'جاري حفظ الفاتورة...'
                    : `تأكيد وحفظ الفاتورة (${formatMoney(cartTotal, activeCurrency.symbol)})`}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <BarcodeScannerModal
        open={scannerOpen}
        title="ماسح الباركود ورمز QR للبيع"
        description="وجّه الكاميرا نحو الباركود أو رمز QR على المنتج لعرض بياناته وإضافته للسلة فوراً."
        lastMatchText={scanMatchText}
        lastErrorText={scanErrorText}
        extraContent={renderScannedProductCard(true)}
        onScanCode={handleScannedCode}
        onClose={() => setScannerOpen(false)}
      />
    </div>
  );
};
