import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  Camera,
  Check,
  ClipboardList,
  Edit3,
  FolderPlus,
  Lock,
  Plus,
  Printer,
  QrCode,
  Search,
  Tag,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { apiFetch, formatDateTime, formatMoney } from '../api.ts';
import { BarcodePrintModal, BarcodeSvg } from './BarcodeLabel.tsx';
import { BarcodeScannerModal } from './BarcodeScannerModal.tsx';
import { SmartNumberInput } from './SmartNumberInput.tsx';
import { getVisibleProductSku, isCustomProductBarcode } from '../utils/barcode.ts';
import { matchesCategory, matchesSearch, normalizeExactCode } from '../utils/search.ts';
import type {
  BestSellersPeriod,
  BestSellersReport,
  CategoryItem,
  DamageLogAdmin,
  DamageLogSeller,
  ProductAdmin,
  ProductSeller,
  PublicUser,
  ReturnRequest,
  StocktakingRow,
} from '../types.ts';

interface InventoryViewProps {
  user: PublicUser;
  initialSubTab?: 'products' | 'stocktaking' | 'best_sellers';
  products: (ProductAdmin | ProductSeller)[];
  categories: CategoryItem[];
  nextProductSku?: string;
  stocktaking: StocktakingRow[];
  returns: ReturnRequest[];
  damageLogs: (DamageLogAdmin | DamageLogSeller)[];
  syncSignal?: number;
  onRefresh: () => Promise<void>;
}

type VarianceFilter = 'all' | 'matched' | 'shortage' | 'surplus' | 'uncounted';
type StocktakingSort = 'default' | 'most_sold' | 'lowest_stock' | 'most_damaged' | 'most_returned';

function isCode128Printable(val: string | null | undefined): boolean {
  const clean = (val ?? '').trim();
  return clean.length > 0 && /^[\x20-\x7E]{1,48}$/.test(clean);
}

export const InventoryView: React.FC<InventoryViewProps> = ({
  user,
  initialSubTab = 'products',
  products,
  categories,
  nextProductSku = 'CB-0001',
  stocktaking,
  returns,
  damageLogs,
  syncSignal = 0,
  onRefresh,
}) => {
  const isAdmin = user.role === 'SUPER_ADMIN' || user.role === 'ADMIN';
  const [subTab, setSubTab] = useState<'products' | 'stocktaking' | 'best_sellers'>(initialSubTab);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [stockStatusFilter, setStockStatusFilter] = useState<'all' | 'in_stock' | 'low' | 'out'>('all');
  const [varianceFilter, setVarianceFilter] = useState<VarianceFilter>('all');
  const [stocktakingSort, setStocktakingSort] = useState<StocktakingSort>('default');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductAdmin | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);

  // Category Management Modal state
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [savingCategory, setSavingCategory] = useState(false);
  const [categoryError, setCategoryError] = useState<string | null>(null);
  const [deletingCategoryId, setDeletingCategoryId] = useState<number | null>(null);

  // Barcode printing & scanning state
  const [barcodePrintProduct, setBarcodePrintProduct] = useState<(ProductAdmin | ProductSeller) | null>(null);
  const [justCreatedProduct, setJustCreatedProduct] = useState<ProductAdmin | null>(null);
  const [justCreatedIsCustom, setJustCreatedIsCustom] = useState(false);
  const [scannerMode, setScannerMode] = useState<'toolbar' | 'form' | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);

  // Best Sellers state
  const [bestPeriod, setBestPeriod] = useState<BestSellersPeriod>('all');
  const [bestCategory, setBestCategory] = useState<string>('ALL');
  const [bestSearch, setBestSearch] = useState('');
  const [bestReport, setBestReport] = useState<BestSellersReport | null>(null);
  const [loadingBest, setLoadingBest] = useState(false);

  // Quick Damage Modal inside Stocktaking
  const [damageProduct, setDamageProduct] = useState<StocktakingRow | null>(null);
  const [damageQty, setDamageQty] = useState('1');
  const [damageReason, setDamageReason] = useState('');
  const [submittingDamage, setSubmittingDamage] = useState(false);

  // Form state (Admin only)
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [barcodeInput, setBarcodeInput] = useState('');
  const [barcodeLocked, setBarcodeLocked] = useState(false);
  const [category, setCategory] = useState('عام');
  const [stockQuantity, setStockQuantity] = useState('');
  const [lowStockAlert, setLowStockAlert] = useState('5');
  const [wholesalePrice, setWholesalePrice] = useState('');
  const [minSellingPrice, setMinSellingPrice] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Stocktaking inline shelf counts
  const [shelfCounts, setShelfCounts] = useState<Record<number, string>>({});
  const [savingStockId, setSavingStockId] = useState<number | null>(null);
  const [busyReturnId, setBusyReturnId] = useState<number | null>(null);

  const loadBestSellers = useCallback(async () => {
    if (!isAdmin || subTab !== 'best_sellers') return;
    setLoadingBest(true);
    try {
      const params = new URLSearchParams({ period: bestPeriod, category: bestCategory });
      if (bestSearch.trim()) params.set('search', bestSearch.trim());
      const data = await apiFetch<BestSellersReport>(`/api/analytics/best-sellers?${params.toString()}`);
      setBestReport(data);
    } catch {
      // ignore transient errors
    } finally {
      setLoadingBest(false);
    }
  }, [isAdmin, subTab, bestPeriod, bestCategory, bestSearch]);

  useEffect(() => {
    void loadBestSellers();
  }, [loadBestSellers, syncSignal]);

  const adminCategoryNames = useMemo(() => {
    const names = new Set<string>(['عام']);
    for (const c of categories) {
      if (c.name?.trim()) names.add(c.name.trim());
    }
    return Array.from(names);
  }, [categories]);

  const availableCategories = useMemo(() => {
    const set = new Set<string>(adminCategoryNames);
    for (const p of products) {
      const cat = (p.category || 'عام').trim() || 'عام';
      set.add(cat);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [adminCategoryNames, products]);

  const productSelectCategories = useMemo(() => {
    const set = new Set<string>(adminCategoryNames);
    if (category.trim()) set.add(category.trim());
    return Array.from(set);
  }, [adminCategoryNames, category]);

  useEffect(() => {
    if (categoryFilter !== 'ALL' && !availableCategories.some((c) => matchesCategory(categoryFilter, c))) {
      setCategoryFilter('ALL');
    }
  }, [availableCategories, categoryFilter]);

  useEffect(() => {
    if (bestCategory !== 'ALL' && !availableCategories.some((c) => matchesCategory(bestCategory, c))) {
      setBestCategory('ALL');
    }
  }, [availableCategories, bestCategory]);

  const filteredProducts = useMemo(() => {
    return products.filter((p) => {
      const pCat = (p.category || 'عام').trim() || 'عام';
      if (!matchesCategory(categoryFilter, pCat)) return false;
      const qty = p.stock_quantity ?? 0;
      if (stockStatusFilter === 'out' && qty > 0) return false;
      if (stockStatusFilter === 'low' && (qty <= 0 || qty > p.low_stock_alert)) return false;
      if (stockStatusFilter === 'in_stock' && qty <= 0) return false;
      return matchesSearch(search, p.name, p.sku, p.barcode, pCat);
    });
  }, [products, search, categoryFilter, stockStatusFilter]);

  const filteredStocktaking = useMemo(() => {
    const list = stocktaking.filter((r) => {
      const rCat = (r.category || 'عام').trim() || 'عام';
      if (!matchesCategory(categoryFilter, rCat)) return false;
      if (!matchesSearch(search, r.name, r.sku, r.barcode, rCat, r.return_reasons)) {
        return false;
      }
      if (varianceFilter === 'all') return true;
      if (varianceFilter === 'uncounted') return r.actual_count === null;
      if (r.variance === null) return false;
      if (varianceFilter === 'matched') return r.variance === 0;
      if (varianceFilter === 'shortage') return r.variance < 0;
      if (varianceFilter === 'surplus') return r.variance > 0;
      return true;
    });

    const sorted = [...list];
    if (stocktakingSort === 'most_sold') {
      sorted.sort((a, b) => b.sold_quantity - a.sold_quantity || a.book_stock - b.book_stock);
    } else if (stocktakingSort === 'lowest_stock') {
      sorted.sort((a, b) => a.book_stock - b.book_stock || b.sold_quantity - a.sold_quantity);
    } else if (stocktakingSort === 'most_damaged') {
      sorted.sort((a, b) => b.damaged_quantity - a.damaged_quantity || b.sold_quantity - a.sold_quantity);
    } else if (stocktakingSort === 'most_returned') {
      sorted.sort((a, b) => b.returned_quantity - a.returned_quantity || b.sold_quantity - a.sold_quantity);
    }
    return sorted;
  }, [stocktaking, search, categoryFilter, varianceFilter, stocktakingSort]);

  const topSellingStockRows = useMemo(
    () =>
      [...stocktaking]
        .filter((r) => r.sold_quantity > 0)
        .sort((a, b) => b.sold_quantity - a.sold_quantity || a.book_stock - b.book_stock)
        .slice(0, 6),
    [stocktaking]
  );

  const pendingReturns = useMemo(() => returns.filter((r) => r.status === 'PENDING'), [returns]);
  const adminDamageLogs = useMemo(
    () => (isAdmin ? (damageLogs as DamageLogAdmin[]) : []),
    [damageLogs, isAdmin]
  );

  const totalBookStock = useMemo(
    () => stocktaking.reduce((sum, r) => sum + r.book_stock, 0),
    [stocktaking]
  );
  const lowOrOutCount = useMemo(
    () => products.filter((p) => (p.stock_quantity ?? 0) <= p.low_stock_alert).length,
    [products]
  );
  const totalSoldPieces = useMemo(
    () => stocktaking.reduce((sum, r) => sum + r.sold_quantity, 0),
    [stocktaking]
  );
  const totalReturnedPieces = useMemo(
    () => stocktaking.reduce((sum, r) => sum + r.returned_quantity, 0),
    [stocktaking]
  );
  const totalDamagedPieces = useMemo(
    () => adminDamageLogs.reduce((sum, d) => sum + d.quantity, 0),
    [adminDamageLogs]
  );

  const stocktakingSummary = useMemo(() => {
    const counted = stocktaking.filter((r) => r.actual_count !== null);
    if (counted.length === 0) {
      return { matchPct: '—', netDiff: 0, countedCount: 0 };
    }
    const matched = counted.filter((r) => r.variance === 0).length;
    const pct = ((matched / counted.length) * 100).toFixed(1);
    const netDiff = counted.reduce((acc, r) => acc + (r.variance ?? 0), 0);
    return { matchPct: `${pct}%`, netDiff, countedCount: counted.length };
  }, [stocktaking]);

  const findProductByCode = useCallback(
    (raw: string): ProductAdmin | null => {
      const clean = normalizeExactCode(raw);
      if (!clean) return null;
      const found = products.find((p) => {
        const b = normalizeExactCode(p.barcode);
        const s = normalizeExactCode(p.sku);
        return (b && b === clean) || (s && s === clean);
      });
      if (!found || !('wholesale_price' in found)) return null;
      return found;
    },
    [products]
  );

  const duplicateBarcodeProduct = useMemo(() => {
    const clean = normalizeExactCode(barcodeInput);
    if (!clean) return null;
    const found = products.find((p) => {
      if (editingProduct && p.id === editingProduct.id) return false;
      const b = normalizeExactCode(p.barcode);
      const s = normalizeExactCode(p.sku);
      return (b && b === clean) || (s && s === clean);
    });
    if (!found || !('wholesale_price' in found)) return null;
    return found;
  }, [barcodeInput, products, editingProduct]);

  const openAddModal = useCallback(
    (prefillBarcode = '') => {
      const cleanPrefill = prefillBarcode.trim();
      const hasCustom = isCustomProductBarcode(cleanPrefill);
      setEditingProduct(null);
      setName('');
      setSku(hasCustom ? '' : nextProductSku);
      setBarcodeInput(cleanPrefill);
      setBarcodeLocked(hasCustom);
      setCategory(categoryFilter !== 'ALL' ? categoryFilter : 'عام');
      setStockQuantity('0');
      setLowStockAlert('5');
      setWholesalePrice('0');
      setMinSellingPrice('0');
      setError(null);
      setModalOpen(true);
    },
    [nextProductSku, categoryFilter]
  );

  const openEditModal = useCallback((p: ProductAdmin) => {
    const hasCustom = isCustomProductBarcode(p.barcode);
    setEditingProduct(p);
    setName(p.name);
    setSku(hasCustom ? (getVisibleProductSku(p.sku, p.barcode) ?? '') : (p.sku ?? `CB-${String(p.id).padStart(4, '0')}`));
    setBarcodeInput(p.barcode ?? '');
    setBarcodeLocked(hasCustom);
    setCategory((p.category || 'عام').trim() || 'عام');
    setStockQuantity(String(p.stock_quantity));
    setLowStockAlert(String(p.low_stock_alert));
    setWholesalePrice(String(p.wholesale_price));
    setMinSellingPrice(String(p.min_selling_price));
    setError(null);
    setModalOpen(true);
  }, []);

  const handleInventoryScan = useCallback(
    (rawCode: string) => {
      const clean = rawCode.trim();
      if (!clean) return;
      if (scannerMode === 'form') {
        const hasCustom = isCustomProductBarcode(clean);
        const dup = findProductByCode(clean);
        const isDuplicate = Boolean(dup && (!editingProduct || dup.id !== editingProduct.id));
        setBarcodeInput(clean);
        if (hasCustom && !isDuplicate) {
          setBarcodeLocked(true);
          setSku('');
        } else {
          setBarcodeLocked(false);
        }
        setError(null);
        setScannerMode(null);
        return;
      }
      const matched = findProductByCode(clean);
      setScannerMode(null);
      if (matched) {
        setScanNotice(`تم فتح بيانات الصنف المسجل: ${matched.name}`);
        openEditModal(matched);
      } else {
        setScanNotice(`تم التقاط رمز جديد (${clean}) — أكمل بيانات الصنف لحفظه.`);
        openAddModal(clean);
      }
    },
    [scannerMode, editingProduct, findProductByCode, openEditModal, openAddModal]
  );

  // Global USB/Bluetooth hardware barcode scanner listener for Admin inventory screen
  const wedgeBufferRef = useRef<{ value: string; lastTime: number }>({ value: '', lastTime: 0 });
  useEffect(() => {
    if (!isAdmin || modalOpen || scannerMode || categoryModalOpen || damageProduct || barcodePrintProduct) {
      return;
    }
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
          const matched = findProductByCode(scanned);
          if (matched) {
            setScanNotice(`تم فتح بيانات الصنف المسجل: ${matched.name}`);
            openEditModal(matched);
          } else {
            setScanNotice(`تم التقاط رمز جديد (${scanned}) — أكمل بيانات الصنف لحفظه.`);
            openAddModal(scanned);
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
  }, [
    isAdmin,
    modalOpen,
    scannerMode,
    categoryModalOpen,
    damageProduct,
    barcodePrintProduct,
    findProductByCode,
    openEditModal,
    openAddModal,
  ]);

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        category: category.trim() || 'عام',
        barcode: barcodeInput.trim(),
        stock_quantity: Number(stockQuantity === '' ? 0 : stockQuantity),
        low_stock_alert: Number(lowStockAlert === '' ? 5 : lowStockAlert),
        wholesale_price: Number(wholesalePrice === '' ? 0 : wholesalePrice),
        min_selling_price: Number(minSellingPrice === '' ? 0 : minSellingPrice),
      };
      if (editingProduct) {
        await apiFetch(`/api/products/${editingProduct.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        const res = await apiFetch<{ product: ProductAdmin; barcode_is_custom?: boolean }>('/api/products', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (res.product) {
          setJustCreatedProduct(res.product);
          setJustCreatedIsCustom(Boolean(res.barcode_is_custom));
        }
      }
      setScanNotice(null);
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ الصنف');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    setCategoryError(null);
    setSavingCategory(true);
    try {
      await apiFetch('/api/categories', {
        method: 'POST',
        body: JSON.stringify({ name: trimmed }),
      });
      setNewCategoryName('');
      if (modalOpen) {
        setCategory(trimmed);
      }
      await onRefresh();
    } catch (err) {
      setCategoryError(err instanceof Error ? err.message : 'تعذر إضافة الفئة');
    } finally {
      setSavingCategory(false);
    }
  };

  const handleDeleteCategory = async (catId: number) => {
    setCategoryError(null);
    setDeletingCategoryId(catId);
    try {
      await apiFetch(`/api/categories/${catId}`, { method: 'DELETE' });
      await onRefresh();
    } catch (err) {
      setCategoryError(err instanceof Error ? err.message : 'تعذر حذف الفئة');
    } finally {
      setDeletingCategoryId(null);
    }
  };

  const handleHardDelete = async (id: number) => {
    try {
      await apiFetch(`/api/products/${id}`, { method: 'DELETE' });
      setDeleteConfirmId(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف الصنف');
    }
  };

  const handleSaveShelfCount = async (row: StocktakingRow) => {
    const raw = shelfCounts[row.product_id] ?? (row.actual_count !== null ? String(row.actual_count) : '');
    if (raw === '') return;
    setError(null);
    setSavingStockId(row.product_id);
    try {
      await apiFetch(`/api/stocktaking/${row.product_id}`, {
        method: 'PUT',
        body: JSON.stringify({ actual_count: Number(raw) }),
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ الجرد الفعلي');
    } finally {
      setSavingStockId(null);
    }
  };

  const handleReturnDecision = async (id: number, action: 'approve' | 'reject') => {
    setError(null);
    setBusyReturnId(id);
    try {
      await apiFetch(`/api/returns/${id}/${action}`, { method: 'POST' });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تنفيذ الإجراء');
    } finally {
      setBusyReturnId(null);
    }
  };

  const handleQuickDamage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!damageProduct) return;
    setError(null);
    setSubmittingDamage(true);
    try {
      await apiFetch('/api/damage-logs', {
        method: 'POST',
        body: JSON.stringify({
          product_id: damageProduct.product_id,
          quantity: Number(damageQty),
          reason: damageReason.trim(),
        }),
      });
      setDamageProduct(null);
      setDamageQty('1');
      setDamageReason('');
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
            {isAdmin ? 'إدارة الأصناف والمخزون والجرد الفعلي' : 'المخزون الحالي والحد الأدنى للأسعار'}
          </h2>
          <p className="text-sm text-slate-600">
            {isAdmin
              ? 'إضافة وتعديل وحذف الأصناف نهائياً مع الحفاظ على الفواتير التاريخية وإجراء الجرد الفعلي.'
              : 'الاطلاع على الكميات المتاحة بالأرقام والحد الأدنى المسموح للبيع بالجنيه المصري.'}
          </p>
        </div>

        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-white border border-[#E5E1D8] rounded-lg">
              <button
                type="button"
                onClick={() => setSubTab('products')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                  subTab === 'products' ? 'bg-[#132238] text-white' : 'text-slate-600'
                }`}
              >
                الأصناف والمخزون
              </button>
              <button
                type="button"
                onClick={() => setSubTab('stocktaking')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                  subTab === 'stocktaking' ? 'bg-[#132238] text-white' : 'text-slate-600'
                }`}
              >
                <ClipboardList className="w-3.5 h-3.5" />
                الجرد الشامل
              </button>
              <button
                type="button"
                onClick={() => setSubTab('best_sellers')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                  subTab === 'best_sellers' ? 'bg-[#132238] text-white' : 'text-slate-600'
                }`}
              >
                <Award className="w-3.5 h-3.5 text-[#E5BD67]" />
                الأكثر مبيعاً
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setCategoryError(null);
                setCategoryModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-[#D8D3C8] hover:border-[#132238] text-[#132238] text-xs font-bold rounded-lg cursor-pointer"
            >
              <FolderPlus className="w-4 h-4 text-[#C89B3C]" />
              إضافة فئة
            </button>
            <button
              type="button"
              onClick={() => {
                setScanNotice(null);
                setScannerMode('toolbar');
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold rounded-lg cursor-pointer"
            >
              <Camera className="w-4 h-4" />
              مسح باركود / QR
            </button>
            <button
              type="button"
              onClick={() => openAddModal()}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              إضافة صنف جديد
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">{error}</div>
      )}

      {justCreatedProduct && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-emerald-900 min-w-0">
            <QrCode className="w-4 h-4 text-emerald-700 shrink-0" />
            <span className="break-words">
              {justCreatedIsCustom ? (
                <>
                  تمت إضافة <strong>{justCreatedProduct.name}</strong> بباركوده الأصلي:{' '}
                  <span className="font-mono-num font-bold break-all" dir="ltr">
                    {justCreatedProduct.barcode}
                  </span>{' '}
                  — مقفول التعديل عليه ولم يتم توليد كود داخلي.
                </>
              ) : (
                <>
                  تمت إضافة <strong>{justCreatedProduct.name}</strong> وتوليد باركود تلقائي:{' '}
                  <span className="font-mono-num font-bold">{justCreatedProduct.barcode}</span>
                </>
              )}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {isCode128Printable(justCreatedProduct.barcode) && (
              <button
                type="button"
                onClick={() => setBarcodePrintProduct(justCreatedProduct)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#132238] text-white text-xs font-bold rounded-lg cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                طباعة الباركود
              </button>
            )}
            <button
              type="button"
              onClick={() => setJustCreatedProduct(null)}
              className="p-1 text-emerald-700 hover:text-emerald-900 cursor-pointer"
              aria-label="إغلاق"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Search & Filter Bar */}
      {subTab !== 'best_sellers' && (
        <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto sm:flex-1 min-w-0">
            <div className="relative w-full sm:flex-1 min-w-0 sm:max-w-xs">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="بحث باسم الصنف، الكود، الباركود، أو الفئة..."
                className="w-full pr-9 pl-8 py-2 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:border-[#132238]"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#132238] p-0.5 cursor-pointer"
                  aria-label="مسح البحث"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <Tag className="w-4 h-4 text-[#C89B3C] shrink-0" />
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="w-full sm:w-auto px-3 py-2 border border-[#D8D3C8] rounded-lg text-sm sm:text-xs bg-white text-[#132238] focus:outline-none focus:border-[#132238]"
              >
                <option value="ALL">جميع الفئات ({products.length})</option>
                {availableCategories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            {(!isAdmin || subTab === 'products') && (
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <span className="text-xs font-semibold text-slate-500 shrink-0">الحالة:</span>
                <select
                  value={stockStatusFilter}
                  onChange={(e) => setStockStatusFilter(e.target.value as 'all' | 'in_stock' | 'low' | 'out')}
                  className="w-full sm:w-auto px-3 py-2 border border-[#D8D3C8] rounded-lg text-sm sm:text-xs bg-white text-[#132238] focus:outline-none focus:border-[#132238]"
                >
                  <option value="all">كل الحالات</option>
                  <option value="in_stock">متوفر بالمخزون</option>
                  <option value="low">مخزون منخفض</option>
                  <option value="out">نافد (0)</option>
                </select>
              </div>
            )}
          </div>

          {isAdmin && subTab === 'stocktaking' && (
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-500">ترتيب حسب:</span>
                <select
                  value={stocktakingSort}
                  onChange={(e) => setStocktakingSort(e.target.value as StocktakingSort)}
                  className="px-3 py-2 border border-[#D8D3C8] rounded-lg text-sm sm:text-xs bg-white text-[#132238] focus:outline-none"
                >
                  <option value="default">الأحدث إضافة</option>
                  <option value="most_sold">الأكثر مبيعاً</option>
                  <option value="lowest_stock">الأقل متبقياً بالمخزون</option>
                  <option value="most_damaged">الأكثر هالكاً وتلفاً</option>
                  <option value="most_returned">الأكثر مرتجعاً</option>
                </select>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-500">حالة الجرد:</span>
                <select
                  value={varianceFilter}
                  onChange={(e) => setVarianceFilter(e.target.value as VarianceFilter)}
                  className="px-3 py-2 border border-[#D8D3C8] rounded-lg text-sm sm:text-xs bg-white text-[#132238] focus:outline-none"
                >
                  <option value="all">الكل</option>
                  <option value="matched">مطابق</option>
                  <option value="shortage">عجز</option>
                  <option value="surplus">زيادة</option>
                  <option value="uncounted">غير مجرود</option>
                </select>
              </div>
            </div>
          )}

          {(search || categoryFilter !== 'ALL' || stockStatusFilter !== 'all' || varianceFilter !== 'all' || stocktakingSort !== 'default') && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setCategoryFilter('ALL');
                setStockStatusFilter('all');
                setVarianceFilter('all');
                setStocktakingSort('default');
              }}
              className="px-3 py-1.5 rounded-lg border border-[#D8D3C8] hover:border-[#132238] text-xs font-semibold text-[#132238] bg-[#FAF8F3] cursor-pointer"
            >
              مسح الفلاتر
            </button>
          )}
        </div>
      )}

      {/* Products Table / Mobile Cards */}
      {(!isAdmin || subTab === 'products') && (
        <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
          {filteredProducts.length === 0 ? (
            <div className="p-10 text-center space-y-2.5 text-sm text-slate-500">
              <p>لا توجد أصناف مطابقة حالياً.</p>
              {(search || categoryFilter !== 'ALL' || stockStatusFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setCategoryFilter('ALL');
                    setStockStatusFilter('all');
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-[#132238] text-white text-xs font-semibold cursor-pointer"
                >
                  إعادة ضبط البحث والفلاتر
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-sm text-right">
                  <thead>
                    <tr className="border-b border-[#E5E1D8] bg-[#FAF8F3] text-xs text-slate-600">
                      <th className="py-3 px-4 font-semibold">الكود</th>
                      <th className="py-3 px-4 font-semibold">اسم الصنف</th>
                      <th className="py-3 px-4 font-semibold">الفئة</th>
                      <th className="py-3 px-4 font-semibold">الكمية المتاحة</th>
                      <th className="py-3 px-4 font-semibold">حد التنبيه</th>
                      {isAdmin && <th className="py-3 px-4 font-semibold">سعر الجملة (ج.م)</th>}
                      <th className="py-3 px-4 font-semibold">الحد الأدنى للبيع (ج.م)</th>
                      <th className="py-3 px-4 font-semibold">الحالة</th>
                      {isAdmin && <th className="py-3 px-4 font-semibold">إجراءات</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0EDE6]">
                    {filteredProducts.map((p) => {
                      const qty = p.stock_quantity ?? 0;
                      const isLow = qty <= p.low_stock_alert;
                      return (
                      <tr key={p.id} className="hover:bg-[#FAF8F3]">
                        <td className="py-3 px-4 font-mono-num text-slate-500">
                          {(() => {
                            const visibleSku = getVisibleProductSku(p.sku, p.barcode);
                            return (
                              <>
                                {visibleSku && <div>{visibleSku}</div>}
                                {p.barcode && (
                                  <div
                                    className={`${visibleSku ? 'text-[11px] text-slate-400' : 'text-xs text-slate-600 font-semibold'} max-w-[180px] truncate`}
                                    dir="ltr"
                                    title={p.barcode}
                                  >
                                    {p.barcode}
                                  </div>
                                )}
                                {!visibleSku && !p.barcode && <div>—</div>}
                              </>
                            );
                          })()}
                        </td>
                        <td className="py-3 px-4 font-semibold text-[#132238]">{p.name}</td>
                        <td className="py-3 px-4 text-xs font-semibold text-slate-700">
                          <span className="px-2 py-0.5 rounded-md bg-[#FAF8F3] border border-[#E5E1D8]">
                            {p.category || 'عام'}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-mono-num font-bold text-[#132238]">{qty} قطعة</td>
                        <td className="py-3 px-4 font-mono-num text-slate-600">{p.low_stock_alert}</td>
                        {isAdmin && 'wholesale_price' in p && (
                          <td className="py-3 px-4 font-mono-num font-semibold text-[#132238]">
                            {formatMoney(p.wholesale_price, 'ج.م')}
                          </td>
                        )}
                        <td className="py-3 px-4 font-mono-num font-semibold text-[#132238]">
                          {formatMoney(p.min_selling_price, 'ج.م')}
                        </td>
                        <td className="py-3 px-4 text-xs font-semibold">
                          {qty === 0 ? (
                            <span className="text-red-700">نفد المخزون</span>
                          ) : isLow ? (
                            <span className="text-amber-700">مخزون منخفض</span>
                          ) : (
                            <span className="text-emerald-700">متوفر</span>
                          )}
                        </td>
                        {isAdmin && 'wholesale_price' in p && (
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setBarcodePrintProduct(p)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[#132238] bg-[#FAF8F3] hover:bg-[#EFECE4] border border-[#D8D3C8] rounded-md text-xs font-semibold cursor-pointer"
                                title="طباعة باركود"
                              >
                                <Printer className="w-3.5 h-3.5 text-[#C89B3C]" />
                                <span>باركود</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditModal(p)}
                                className="p-1.5 text-slate-600 hover:text-[#132238] rounded-md hover:bg-slate-100 cursor-pointer"
                                title="تعديل"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeleteConfirmId(p.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-md text-xs font-semibold cursor-pointer"
                                title="حذف نهائي"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>حذف نهائي</span>
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-[#F0EDE6]">
              {filteredProducts.map((p) => {
                const qty = p.stock_quantity ?? 0;
                const isLow = qty <= p.low_stock_alert;
                return (
                  <div key={p.id} className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-bold text-[#132238] text-sm">{p.name}</div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5">
                          {(() => {
                            const visibleSku = getVisibleProductSku(p.sku, p.barcode);
                            return (
                              <>
                                {visibleSku && <span className="font-mono-num">{visibleSku}</span>}
                                {p.barcode && (
                                  <span
                                    className="font-mono-num text-[11px] max-w-[160px] truncate"
                                    dir="ltr"
                                    title={p.barcode}
                                  >
                                    {p.barcode}
                                  </span>
                                )}
                              </>
                            );
                          })()}
                          <span>·</span>
                          <span className="px-1.5 py-0.5 rounded bg-[#FAF8F3] border border-[#E5E1D8] text-[#132238] font-medium">
                            {p.category || 'عام'}
                          </span>
                        </div>
                      </div>
                      <span
                        className={`text-xs font-bold shrink-0 ${
                          qty === 0 ? 'text-red-700' : isLow ? 'text-amber-700' : 'text-emerald-700'
                        }`}
                      >
                        {qty} قطعة
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 font-mono-num">
                      {isAdmin && 'wholesale_price' in p && (
                        <span>جملة: {formatMoney(p.wholesale_price, 'ج.م')}</span>
                      )}
                      <span>أقل بيع: {formatMoney(p.min_selling_price, 'ج.م')}</span>
                      <span>حد التنبيه: {p.low_stock_alert}</span>
                    </div>
                    {isAdmin && 'wholesale_price' in p && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setBarcodePrintProduct(p)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#D8D3C8] bg-[#FAF8F3] rounded-lg text-xs font-semibold text-[#132238] cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5 text-[#C89B3C]" />
                          طباعة باركود
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(p)}
                          className="px-3 py-1.5 border border-[#D8D3C8] rounded-lg text-xs font-semibold text-[#132238] cursor-pointer"
                        >
                          تعديل
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteConfirmId(p.id)}
                          className="px-3 py-1.5 border border-red-200 bg-red-50 rounded-lg text-xs font-semibold text-red-700 cursor-pointer"
                        >
                          حذف نهائي
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    )}

      {/* Comprehensive Stocktaking View (Strictly Inventory & Stock Movement — No Financial Reporting) */}
      {isAdmin && subTab === 'stocktaking' && (
        <div className="space-y-6">
          {/* 4 Inventory-Only Summary KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 space-y-1">
              <div className="text-xs font-semibold text-slate-500">المتبقي حالياً بالمخزون</div>
              <div className="text-xl font-bold text-[#132238] font-mono-num">{totalBookStock} قطعة</div>
              <div className="text-xs text-slate-500 font-mono-num">
                {products.length} صنف مسجل · {lowOrOutCount} منخفض أو نافد
              </div>
            </div>

            <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 space-y-1">
              <div className="text-xs font-semibold text-slate-500">حركة البيع والاسترجاع</div>
              <div className="text-xl font-bold text-[#132238] font-mono-num">{totalSoldPieces} قطعة مباعة</div>
              <div className="text-xs text-amber-700 font-mono-num">
                المرتجع الفعلي: {totalReturnedPieces} قطعة · {pendingReturns.length} طلبات معلقة
              </div>
            </div>

            <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 space-y-1">
              <div className="text-xs font-semibold text-slate-500">إجمالي الهالك والتالف</div>
              <div className="text-xl font-bold text-red-700 font-mono-num">{totalDamagedPieces} قطعة تالفة</div>
              <div className="text-xs text-slate-500 font-mono-num">
                عبر {adminDamageLogs.length} سجل هالك (كميات مخزون فقط)
              </div>
            </div>

            <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 space-y-1">
              <div className="text-xs font-semibold text-slate-500">نسبة مطابقة الجرد الفعلي</div>
              <div className="text-xl font-bold text-emerald-700 font-mono-num">{stocktakingSummary.matchPct}</div>
              <div className="text-xs text-slate-500 font-mono-num">
                {stocktakingSummary.countedCount > 0
                  ? `صافي الفارق: ${stocktakingSummary.netDiff} قطعة`
                  : 'أدخل العدد الفعلي على الرف لحساب المطابقة'}
              </div>
            </div>
          </div>

          {/* Top-Selling Products Highlight (Inventory Movement Only) */}
          <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E5E1D8] bg-[#FAF8F3] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-[#C89B3C]" />
                <h3 className="text-sm font-bold text-[#132238]">الأصناف الأكثر مبيعاً وحركتها في المخزون</h3>
              </div>
              <span className="text-xs text-slate-500">ترتيب تلقائي حسب صافي القطع المباعة</span>
            </div>

            {topSellingStockRows.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">لم تُسجّل مبيعات على الأصناف حتى الآن.</div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 p-4">
                {topSellingStockRows.map((item, idx) => (
                  <div
                    key={item.product_id}
                    className="p-3.5 rounded-xl border border-[#E5E1D8] bg-[#FAF8F3]/60 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="px-1.5 py-0.5 rounded bg-[#132238] text-[#E5BD67] text-[10px] font-bold font-mono-num">
                            #{idx + 1}
                          </span>
                          <span className="font-bold text-sm text-[#132238] truncate">{item.name}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5">
                          {(() => {
                            const visibleSku = getVisibleProductSku(item.sku, item.barcode);
                            const label = visibleSku || item.barcode;
                            return label ? <span className="font-mono-num" dir="ltr">{label}</span> : null;
                          })()}
                          <span>· {item.category || 'عام'}</span>
                        </div>
                      </div>
                      <span
                        className={`text-xs font-bold font-mono-num shrink-0 ${
                          item.book_stock === 0 ? 'text-red-700' : 'text-emerald-700'
                        }`}
                      >
                        متبقي: {item.book_stock}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs font-mono-num text-slate-700 pt-1 border-t border-[#ECE7DC]">
                      <span className="font-bold text-[#132238]">مباع: {item.sold_quantity}</span>
                      <span className="text-amber-700">مرتجع: {item.returned_quantity}</span>
                      <span className="text-red-700">هالك: {item.damaged_quantity}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Stocktaking Table */}
          <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
            {filteredStocktaking.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">لا توجد أصناف مطابقة للجرد.</div>
            ) : (
              <>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-sm text-right">
                    <thead>
                      <tr className="border-b border-[#E5E1D8] bg-[#FAF8F3] text-xs text-slate-600">
                        <th className="py-3 px-3 font-semibold">الصنف</th>
                        <th className="py-3 px-3 font-semibold">المتبقي بالمخزون</th>
                        <th className="py-3 px-3 font-semibold">المباع</th>
                        <th className="py-3 px-3 font-semibold">المرتجعات</th>
                        <th className="py-3 px-3 font-semibold">الهالك والتالف</th>
                        <th className="py-3 px-3 font-semibold">العدد الفعلي على الرف</th>
                        <th className="py-3 px-3 font-semibold">حالة الجرد</th>
                        <th className="py-3 px-3 font-semibold">إجراء</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F0EDE6]">
                      {filteredStocktaking.map((row) => {
                        const inputVal =
                          shelfCounts[row.product_id] ?? (row.actual_count !== null ? String(row.actual_count) : '');
                        const liveVariance =
                          inputVal !== '' && !Number.isNaN(Number(inputVal))
                            ? Number(inputVal) - row.book_stock
                            : row.variance;
                        return (
                          <tr key={row.product_id} className="hover:bg-[#FAF8F3]">
                            <td className="py-3 px-3">
                              <div className="font-semibold text-[#132238]">{row.name}</div>
                              <div className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5">
                                {(() => {
                                  const visibleSku = getVisibleProductSku(row.sku, row.barcode);
                                  const label = visibleSku || row.barcode;
                                  return label ? <span className="font-mono-num" dir="ltr">{label}</span> : null;
                                })()}
                                <span className="px-1.5 py-0.5 rounded bg-[#FAF8F3] border border-[#E5E1D8] text-[11px]">
                                  {row.category || 'عام'}
                                </span>
                              </div>
                            </td>
                            <td className="py-3 px-3 font-mono-num font-bold text-[#132238]">
                              {row.book_stock} قطعة
                            </td>
                            <td className="py-3 px-3 font-mono-num text-slate-700">{row.sold_quantity} قطعة</td>
                            <td className="py-3 px-3">
                              <div className="font-mono-num text-slate-700">{row.returned_quantity} قطعة</div>
                              {row.return_reasons.length > 0 && (
                                <div
                                  className="text-[11px] text-amber-800 max-w-[160px] truncate"
                                  title={row.return_reasons.join(' | ')}
                                >
                                  السبب: {row.return_reasons.join('، ')}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-3 font-mono-num">
                              <div className="text-red-700 font-semibold">{row.damaged_quantity} قطعة</div>
                            </td>
                            <td className="py-3 px-3">
                              <div className="flex items-center gap-1.5">
                                <SmartNumberInput
                                  min="0"
                                  value={inputVal}
                                  onValueChange={(val) =>
                                    setShelfCounts((prev) => ({ ...prev, [row.product_id]: val }))
                                  }
                                  placeholder="العدد"
                                  className="w-20 px-2 py-1.5 border border-[#D8D3C8] rounded-lg text-xs font-mono-num bg-white focus:outline-none focus:border-[#132238]"
                                />
                                <button
                                  type="button"
                                  disabled={savingStockId === row.product_id}
                                  onClick={() => handleSaveShelfCount(row)}
                                  className="p-1.5 bg-[#132238] text-white rounded-lg hover:bg-[#1C3150] cursor-pointer"
                                  title="حفظ الجرد الفعلي"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                            <td className="py-3 px-3 font-mono-num font-bold text-xs">
                              {liveVariance === null ? (
                                <span className="text-slate-400">غير مجرود</span>
                              ) : liveVariance === 0 ? (
                                <span className="text-emerald-700">مطابق (0)</span>
                              ) : liveVariance < 0 ? (
                                <span className="text-red-700">عجز ({liveVariance})</span>
                              ) : (
                                <span className="text-amber-700">زيادة (+{liveVariance})</span>
                              )}
                            </td>
                            <td className="py-3 px-3">
                              <button
                                type="button"
                                disabled={row.book_stock <= 0}
                                onClick={() => {
                                  setDamageProduct(row);
                                  setDamageQty('1');
                                  setDamageReason('');
                                }}
                                className="text-xs font-semibold text-red-700 hover:underline disabled:opacity-40 cursor-pointer whitespace-nowrap"
                              >
                                تسجيل هالك
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards for Stocktaking */}
                <div className="md:hidden divide-y divide-[#F0EDE6]">
                  {filteredStocktaking.map((row) => {
                    const inputVal =
                      shelfCounts[row.product_id] ?? (row.actual_count !== null ? String(row.actual_count) : '');
                    const liveVariance =
                      inputVal !== '' && !Number.isNaN(Number(inputVal))
                        ? Number(inputVal) - row.book_stock
                        : row.variance;
                    return (
                      <div key={row.product_id} className="p-4 space-y-2.5 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-bold text-sm text-[#132238]">{row.name}</div>
                            <div className="text-slate-500 flex items-center gap-1.5 mt-0.5">
                              {(() => {
                                const visibleSku = getVisibleProductSku(row.sku, row.barcode);
                                const label = visibleSku || row.barcode;
                                return label ? <span className="font-mono-num" dir="ltr">{label}</span> : null;
                              })()}
                              <span className="px-1.5 py-0.5 rounded bg-[#FAF8F3] border border-[#E5E1D8] text-[11px]">
                                {row.category || 'عام'}
                              </span>
                            </div>
                          </div>
                          <span className="font-mono-num font-bold text-sm">المتبقي: {row.book_stock}</span>
                        </div>
                        <div className="flex flex-wrap gap-3 text-slate-600 font-mono-num">
                          <span>مباع: {row.sold_quantity}</span>
                          <span>مرتجع: {row.returned_quantity}</span>
                          <span className="text-red-700">هالك: {row.damaged_quantity} قطعة</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <div className="flex items-center gap-1.5">
                            <SmartNumberInput
                              min="0"
                              value={inputVal}
                              onValueChange={(val) =>
                                setShelfCounts((prev) => ({ ...prev, [row.product_id]: val }))
                              }
                              placeholder="العدد الفعلي"
                              className="w-24 px-2 py-1.5 border border-[#D8D3C8] rounded-lg text-base sm:text-xs font-mono-num"
                            />
                            <button
                              type="button"
                              disabled={savingStockId === row.product_id}
                              onClick={() => handleSaveShelfCount(row)}
                              className="p-2 bg-[#132238] text-white rounded-lg cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <div className="font-mono-num font-bold">
                            {liveVariance === null ? (
                              <span className="text-slate-400">غير مجرود</span>
                            ) : liveVariance === 0 ? (
                              <span className="text-emerald-700">مطابق</span>
                            ) : liveVariance < 0 ? (
                              <span className="text-red-700">عجز ({liveVariance})</span>
                            ) : (
                              <span className="text-amber-700">زيادة (+{liveVariance})</span>
                            )}
                          </div>
                        </div>
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={row.book_stock <= 0}
                            onClick={() => {
                              setDamageProduct(row);
                              setDamageQty('1');
                              setDamageReason('');
                            }}
                            className="text-xs font-semibold text-red-700 hover:underline disabled:opacity-40 cursor-pointer"
                          >
                            تسجيل هالك
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {/* Pending Returns & Damage Log Panels (Inventory Quantities Only) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Pending Return Requests */}
            <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#E5E1D8] bg-[#FAF8F3] flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#132238]">طلبات الاسترجاع المعلقة (بانتظار موافقة الأدمن)</h3>
                <span className="text-xs font-mono-num text-amber-700 font-semibold">{pendingReturns.length} طلبات</span>
              </div>

              {pendingReturns.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">لا توجد طلبات استرجاع معلقة حالياً.</div>
              ) : (
                <div className="divide-y divide-[#F0EDE6]">
                  {pendingReturns.map((rr) => (
                    <div key={rr.id} className="p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="space-y-1 min-w-0">
                        <div className="font-bold text-[#132238]">
                          فاتورة #{rr.invoice_number} · {rr.product_name_snapshot} ({rr.return_quantity} قطعة)
                        </div>
                        <div className="text-slate-600">
                          البائع: {rr.requested_by_name} · <span className="font-mono-num">{formatDateTime(rr.created_at)}</span>
                        </div>
                        <div className="text-amber-800">السبب: {rr.return_reason}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busyReturnId === rr.id}
                          onClick={() => handleReturnDecision(rr.id, 'approve')}
                          className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md font-semibold cursor-pointer"
                        >
                          موافقة
                        </button>
                        <button
                          type="button"
                          disabled={busyReturnId === rr.id}
                          onClick={() => handleReturnDecision(rr.id, 'reject')}
                          className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-md font-semibold cursor-pointer"
                        >
                          رفض
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Damage Log (Quantities Only) */}
            <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#E5E1D8] bg-[#FAF8F3] flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[#132238]">سجل القطع الهالكة والتالفة (بالقطع)</h3>
                <span className="text-xs font-mono-num font-bold text-red-700">{totalDamagedPieces} قطعة تالفة</span>
              </div>

              {adminDamageLogs.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">لا توجد قطع هالكة مسجلة.</div>
              ) : (
                <div className="divide-y divide-[#F0EDE6] max-h-80 overflow-y-auto">
                  {adminDamageLogs.slice(0, 20).map((d) => (
                    <div key={d.id} className="p-3.5 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-bold text-[#132238] truncate">{d.product_name_snapshot}</div>
                        <div className="text-slate-600">
                          {d.reporter_name} · {d.reason}
                        </div>
                      </div>
                      <div className="text-left shrink-0 font-mono-num">
                        <div className="font-bold text-red-700">{d.quantity} قطعة</div>
                        <div className="text-[11px] text-slate-400">{formatDateTime(d.created_at)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Product Modal (Admin Only — Mobile Keyboard Responsive) */}
      {modalOpen && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-lg bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] max-h-[92dvh] flex flex-col overflow-hidden my-auto">
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[#E5E1D8] shrink-0">
              <h3 className="text-base font-bold text-[#132238]">
                {editingProduct ? 'تعديل بيانات الصنف' : 'إضافة صنف جديد للمخزون'}
              </h3>
              <button onClick={() => setModalOpen(false)} className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveProduct} className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4 pb-8">
              {error && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg">{error}</div>
              )}

              {scanNotice && (
                <div className="p-2.5 bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-lg flex items-center justify-between gap-2">
                  <span>{scanNotice}</span>
                  <button
                    type="button"
                    onClick={() => setScanNotice(null)}
                    className="text-amber-700 hover:text-amber-950 p-0.5 cursor-pointer shrink-0"
                    aria-label="إغلاق"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-[#132238] mb-1">اسم الصنف</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="مثال: تمثال ألاباستر صغير"
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:border-[#132238]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="block text-xs font-semibold text-[#132238]">
                      الفئة (من قائمة الفئات التي أضافها الأدمن)
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setCategoryError(null);
                        setCategoryModalOpen(true);
                      }}
                      className="text-[11px] font-bold text-[#9A7222] hover:text-[#132238] cursor-pointer"
                    >
                      + إضافة فئة جديدة
                    </button>
                  </div>
                  <select
                    required
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm bg-white text-[#132238] focus:outline-none focus:border-[#132238]"
                  >
                    {productSelectCategories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-[#132238] mb-1">
                    {barcodeLocked
                      ? 'باركود أو رمز QR المنتج (مقفول — غير قابل للتعديل)'
                      : 'باركود أو رمز QR للمنتج (اختياري)'}
                  </label>
                  <div className="flex flex-wrap sm:flex-nowrap items-stretch gap-2">
                    <div className="relative flex-1 min-w-0">
                      {barcodeLocked && (
                        <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      )}
                      <input
                        type="text"
                        dir="ltr"
                        readOnly={barcodeLocked}
                        disabled={barcodeLocked}
                        value={barcodeInput}
                        onChange={(e) => {
                          if (barcodeLocked) return;
                          setBarcodeInput(e.target.value);
                          setError(null);
                        }}
                        placeholder="امسح الباركود أو رمز QR أو اتركه فارغاً للتوليد التلقائي"
                        className={`w-full pr-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num focus:outline-none ${
                          barcodeLocked
                            ? 'pl-9 bg-slate-100 font-bold text-slate-700 cursor-not-allowed'
                            : 'pl-9 focus:border-[#132238]'
                        }`}
                      />
                      {!barcodeLocked && barcodeInput && (
                        <button
                          type="button"
                          onClick={() => setBarcodeInput('')}
                          className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-0.5 cursor-pointer"
                          title="مسح القيمة"
                          aria-label="مسح القيمة"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    {!barcodeLocked && (
                      <button
                        type="button"
                        onClick={() => setScannerMode('form')}
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold rounded-lg cursor-pointer shrink-0"
                      >
                        <Camera className="w-4 h-4" />
                        مسح بالكاميرا
                      </button>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">
                    {barcodeLocked
                      ? 'تم ربط هذا الصنف بالباركود الأصلي الخاص به وهو مقفول ضد التعديل، ولا يُولَّد له كود داخلي.'
                      : 'إذا كان المنتج يحمل باركود أو رمز QR مطبوعاً، امسحه هنا ليُحفظ كما هو ويُقفل التعديل عليه دون توليد كود داخلي. وإذا تركته فارغاً سيولّد النظام كوداً وباركود تلقائياً.'}
                  </p>
                  {duplicateBarcodeProduct && (
                    <div className="mt-2 p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        هذا الرمز مسجل بالفعل لصنف: <strong>{duplicateBarcodeProduct.name}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => openEditModal(duplicateBarcodeProduct)}
                        className="px-2.5 py-1 bg-red-700 hover:bg-red-800 text-white text-[11px] font-bold rounded-md cursor-pointer shrink-0"
                      >
                        فتح الصنف المسجل
                      </button>
                    </div>
                  )}
                </div>

                {editingProduct?.barcode && (
                  <div className="sm:col-span-2 bg-[#FAF8F3] border border-[#E5E1D8] rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[11px] text-slate-500">
                        {isCode128Printable(editingProduct.barcode) ? 'الباركود الحالي للصنف' : 'رمز QR المحفوظ للصنف'}
                      </div>
                      <div className="font-mono-num text-xs font-bold text-[#132238] break-all" dir="ltr">
                        {editingProduct.barcode}
                      </div>
                    </div>
                    {isCode128Printable(editingProduct.barcode) ? (
                      <>
                        <div className="w-32 bg-white px-2 py-1 rounded border border-[#E5E1D8] shrink-0">
                          <BarcodeSvg value={editingProduct.barcode} height={34} className="w-full h-auto" />
                        </div>
                        <button
                          type="button"
                          onClick={() => setBarcodePrintProduct(editingProduct)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#132238] text-white text-xs font-bold rounded-lg cursor-pointer shrink-0"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          طباعة
                        </button>
                      </>
                    ) : (
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-white border border-[#E5E1D8] rounded-lg text-[11px] font-bold text-[#132238] shrink-0">
                        <QrCode className="w-4 h-4 text-[#C89B3C]" />
                        <span>رمز QR مخصص</span>
                      </div>
                    )}
                  </div>
                )}

                {!isCustomProductBarcode(barcodeInput) && (
                  <div>
                    <label className="block text-xs font-semibold text-[#132238] mb-1">
                      الكود (إلزامي وتلقائي — غير قابل للتعديل)
                    </label>
                    <div className="relative">
                      <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        required
                        readOnly
                        disabled
                        value={sku}
                        className="w-full pr-3 pl-9 py-2.5 bg-slate-100 border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num font-bold text-slate-700 cursor-not-allowed focus:outline-none"
                      />
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1">
                      كود تلقائي ثابت من النظام لا يمكن تغييره لمنع التكرار أو أي خطأ.
                    </p>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">الكمية المتاحة</label>
                  <SmartNumberInput
                    min="0"
                    required
                    restoreOnBlurIfEmpty={Boolean(editingProduct)}
                    value={stockQuantity}
                    onValueChange={setStockQuantity}
                    placeholder="0"
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num focus:outline-none focus:border-[#132238]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">حد التنبيه بانخفاض المخزون</label>
                  <SmartNumberInput
                    min="0"
                    required
                    restoreOnBlurIfEmpty={true}
                    value={lowStockAlert}
                    onValueChange={setLowStockAlert}
                    placeholder="5"
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num focus:outline-none focus:border-[#132238]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">
                    سعر الجملة بالجنيه (مخفي عن البائعين)
                  </label>
                  <SmartNumberInput
                    min="0"
                    step="any"
                    required
                    restoreOnBlurIfEmpty={Boolean(editingProduct)}
                    value={wholesalePrice}
                    onValueChange={setWholesalePrice}
                    placeholder="0"
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num focus:outline-none focus:border-[#132238]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-[#132238] mb-1">
                    الحد الأدنى للبيع بالجنيه (Min Price)
                  </label>
                  <SmartNumberInput
                    min="0"
                    step="any"
                    required
                    restoreOnBlurIfEmpty={Boolean(editingProduct)}
                    value={minSellingPrice}
                    onValueChange={setMinSellingPrice}
                    placeholder="0"
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num focus:outline-none focus:border-[#132238]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 sticky bottom-0 bg-white py-2 border-t border-[#F0EDE6]">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2.5 border border-[#D8D3C8] rounded-lg text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2.5 bg-[#132238] text-white rounded-lg text-xs font-bold hover:bg-[#1C3150] disabled:opacity-50 cursor-pointer"
                >
                  {saving ? 'جاري الحفظ...' : 'حفظ الصنف'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Damage Modal from Stocktaking */}
      {damageProduct && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] max-h-[92dvh] flex flex-col overflow-hidden my-auto">
            <div className="flex items-center justify-between px-4 sm:px-5 py-4 border-b border-[#E5E1D8] shrink-0">
              <div className="flex items-center gap-2 text-red-700">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="text-base font-bold">تسجيل هالك: {damageProduct.name}</h3>
              </div>
              <button onClick={() => setDamageProduct(null)} className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleQuickDamage} className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4 pb-8">
              <div>
                <label className="block text-xs font-semibold text-[#132238] mb-1">
                  الكمية التالفة (المتاح: {damageProduct.book_stock})
                </label>
                <SmartNumberInput
                  min="1"
                  max={damageProduct.book_stock}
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
                  placeholder="مثال: قطعة مكسورة أثناء الجرد"
                  className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:border-[#132238]"
                />
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDamageProduct(null)}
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

      {/* Hard Delete Confirmation Modal */}
      {deleteConfirmId !== null && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] p-5 space-y-4 my-auto max-h-[90dvh] overflow-y-auto">
            <h3 className="text-base font-bold text-red-700">تأكيد الحذف النهائي للصنف</h3>
            <p className="text-sm text-slate-600">
              سيتم حذف الصنف نهائياً من جدول الأصناف في قاعدة البيانات، مع الحفاظ التام على بيانات الفواتير التاريخية وسجلات الهالك السابقة.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmId(null)}
                className="px-4 py-2 border border-[#D8D3C8] rounded-lg text-xs font-semibold text-slate-700 cursor-pointer"
              >
                تراجع
              </button>
              <button
                type="button"
                onClick={() => handleHardDelete(deleteConfirmId)}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-bold cursor-pointer"
              >
                حذف نهائي
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Best Sellers Analytics View (Admin Only) */}
      {isAdmin && subTab === 'best_sellers' && (
        <div className="space-y-5">
          <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#FAF8F3] border border-[#E5E1D8] rounded-lg">
              {(
                [
                  { id: 'today', label: 'اليوم' },
                  { id: 'week', label: 'آخر 7 أيام' },
                  { id: 'month', label: 'هذا الشهر' },
                  { id: 'year', label: 'هذه السنة' },
                  { id: 'all', label: 'منذ البداية' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setBestPeriod(p.id)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer transition-colors ${
                    bestPeriod === p.id ? 'bg-[#132238] text-white' : 'text-slate-600 hover:text-[#132238]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <div className="relative flex-1 sm:w-56 min-w-0">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={bestSearch}
                  onChange={(e) => setBestSearch(e.target.value)}
                  placeholder="بحث باسم الصنف أو الباركود..."
                  className="w-full pr-9 pl-8 py-2 border border-[#D8D3C8] rounded-lg text-xs bg-white text-[#132238] focus:outline-none focus:border-[#132238]"
                />
                {bestSearch && (
                  <button
                    type="button"
                    onClick={() => setBestSearch('')}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#132238] p-0.5 cursor-pointer"
                    aria-label="مسح البحث"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <Tag className="w-4 h-4 text-[#C89B3C]" />
                <select
                  value={bestCategory}
                  onChange={(e) => setBestCategory(e.target.value)}
                  className="px-3 py-2 border border-[#D8D3C8] rounded-lg text-xs bg-white text-[#132238] focus:outline-none focus:border-[#132238]"
                >
                  <option value="ALL">كل الفئات</option>
                  {availableCategories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {loadingBest && !bestReport ? (
            <div className="bg-white border border-[#E5E1D8] rounded-xl p-8 text-center text-sm text-slate-500">
              جاري تحليل الأصناف الأكثر مبيعاً...
            </div>
          ) : !bestReport ? (
            <div className="bg-white border border-[#E5E1D8] rounded-xl p-8 text-center text-sm text-slate-500">
              تعذر تحميل بيانات الأكثر مبيعاً.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 space-y-1">
                  <div className="text-xs font-semibold text-slate-500">صافي القطع المباعة</div>
                  <div className="text-xl font-bold text-[#132238] font-mono-num">
                    {bestReport.total_net_pieces_sold} قطعة
                  </div>
                </div>
                <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 space-y-1">
                  <div className="text-xs font-semibold text-slate-500">عدد الأصناف المباعة</div>
                  <div className="text-xl font-bold text-[#132238] font-mono-num">{bestReport.rows.length} صنف</div>
                </div>
                <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 space-y-1">
                  <div className="text-xs font-semibold text-slate-500">القطع المسترجعة في الفترة</div>
                  <div className="text-xl font-bold text-amber-700 font-mono-num">
                    {bestReport.total_returned_pieces} قطعة
                  </div>
                </div>
                <div className="bg-white border border-[#C89B3C]/60 rounded-xl p-4 space-y-1 bg-[#FAF8F3]/60">
                  <div className="text-xs font-semibold text-[#9A7222]">الأعلى مبيعاً (#1)</div>
                  <div className="text-base font-bold text-[#132238] truncate">
                    {bestReport.rows[0]?.name ?? 'لا توجد مبيعات'}
                  </div>
                  {bestReport.rows[0] && (
                    <div className="text-xs font-mono-num text-emerald-700 font-bold">
                      {bestReport.rows[0].net_sold_quantity} قطعة صافية
                    </div>
                  )}
                </div>
              </div>

              {/* Ranked Best Sellers Table */}
              <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#E5E1D8] bg-[#FAF8F3] flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Award className="w-4 h-4 text-[#C89B3C]" />
                    <h3 className="text-sm font-bold text-[#132238]">ترتيب الأصناف الأكثر مبيعاً</h3>
                  </div>
                  <span className="text-xs text-slate-500">مرتب تنازلياً حسب صافي القطع المباعة</span>
                </div>

                {bestReport.rows.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-500">
                    لا توجد مبيعات مسجلة لهذه الفترة أو الفئة.
                  </div>
                ) : (
                  <>
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-sm text-right">
                        <thead>
                          <tr className="border-b border-[#E5E1D8] bg-white text-xs text-slate-600">
                            <th className="py-3 px-4 font-semibold">الترتيب</th>
                            <th className="py-3 px-4 font-semibold">الصنف</th>
                            <th className="py-3 px-4 font-semibold">الفئة</th>
                            <th className="py-3 px-4 font-semibold">صافي المباع</th>
                            <th className="py-3 px-4 font-semibold">إجمالي الفواتير</th>
                            <th className="py-3 px-4 font-semibold">المرتجع</th>
                            <th className="py-3 px-4 font-semibold">المتبقي بالمخزون</th>
                            <th className="py-3 px-4 font-semibold">قيمة المبيعات</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F0EDE6]">
                          {bestReport.rows.map((row, idx) => {
                            const outOfStock = row.current_stock !== null && row.current_stock === 0;
                            const lowStock =
                              row.current_stock !== null &&
                              row.low_stock_alert !== null &&
                              row.current_stock > 0 &&
                              row.current_stock <= row.low_stock_alert;
                            return (
                              <tr key={`${row.product_id ?? row.name}-${idx}`} className="hover:bg-[#FAF8F3]">
                                <td className="py-3 px-4 font-mono-num">
                                  <span
                                    className={`inline-flex items-center justify-center w-7 h-7 rounded-lg text-xs font-bold ${
                                      idx === 0
                                        ? 'bg-[#C89B3C] text-[#132238]'
                                        : idx < 3
                                          ? 'bg-[#132238] text-[#E5BD67]'
                                          : 'bg-[#FAF8F3] text-slate-700 border border-[#E5E1D8]'
                                    }`}
                                  >
                                    #{idx + 1}
                                  </span>
                                </td>
                                <td className="py-3 px-4">
                                  <div className="font-bold text-[#132238]">{row.name}</div>
                                  {(() => {
                                    const visibleSku = getVisibleProductSku(row.sku, row.barcode);
                                    if (!visibleSku && !row.barcode) return null;
                                    return (
                                      <div className="text-[11px] text-slate-500 font-mono-num" dir="ltr">
                                        {[visibleSku, row.barcode].filter(Boolean).join(' · ')}
                                      </div>
                                    );
                                  })()}
                                </td>
                                <td className="py-3 px-4 text-xs">
                                  <span className="px-2 py-0.5 rounded bg-[#FAF8F3] border border-[#E5E1D8] text-slate-700">
                                    {row.category || 'عام'}
                                  </span>
                                </td>
                                <td className="py-3 px-4 font-mono-num font-bold text-emerald-700">
                                  {row.net_sold_quantity} قطعة
                                </td>
                                <td className="py-3 px-4 font-mono-num text-slate-700">{row.invoices_count} فاتورة</td>
                                <td className="py-3 px-4 font-mono-num text-amber-700">{row.returned_quantity} قطعة</td>
                                <td className="py-3 px-4 font-mono-num text-xs font-bold">
                                  {row.current_stock === null ? (
                                    <span className="text-slate-400">صنف محذوف</span>
                                  ) : outOfStock ? (
                                    <span className="text-red-700">نفد (0)</span>
                                  ) : lowStock ? (
                                    <span className="text-amber-700">منخفض ({row.current_stock})</span>
                                  ) : (
                                    <span className="text-[#132238]">{row.current_stock} قطعة</span>
                                  )}
                                </td>
                                <td className="py-3 px-4 text-xs font-mono-num">
                                  {row.currency_breakdown.length === 0 ? (
                                    '—'
                                  ) : (
                                    <div className="space-y-0.5">
                                      {row.currency_breakdown.map((cb) => (
                                        <div key={cb.currency_name} className="font-bold text-[#132238]">
                                          {formatMoney(cb.net_sales, cb.currency_symbol)}
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    <div className="md:hidden divide-y divide-[#F0EDE6]">
                      {bestReport.rows.map((row, idx) => (
                        <div key={`${row.product_id ?? row.name}-m-${idx}`} className="p-4 space-y-1.5 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="px-2 py-0.5 rounded bg-[#132238] text-[#E5BD67] font-mono-num font-bold shrink-0">
                                #{idx + 1}
                              </span>
                              <span className="font-bold text-sm text-[#132238] truncate">{row.name}</span>
                            </div>
                            <span className="font-mono-num font-bold text-emerald-700 shrink-0">
                              {row.net_sold_quantity} قطعة
                            </span>
                          </div>
                          <div className="text-slate-500 flex flex-wrap items-center gap-2">
                            <span>{row.category}</span>
                            <span>· {row.invoices_count} فاتورة</span>
                            <span>· مرتجع: {row.returned_quantity}</span>
                            {row.current_stock !== null && <span>· متبقي: {row.current_stock}</span>}
                          </div>
                          {row.currency_breakdown.length > 0 && (
                            <div className="font-mono-num font-bold text-[#132238] pt-1">
                              {row.currency_breakdown.map((cb) => formatMoney(cb.net_sales, cb.currency_symbol)).join(' | ')}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Admin Categories Management Modal */}
      {categoryModalOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] max-h-[88dvh] flex flex-col overflow-hidden my-auto">
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-[#E5E1D8] shrink-0">
              <div className="flex items-center gap-2">
                <FolderPlus className="w-4 h-4 text-[#C89B3C]" />
                <h3 className="text-base font-bold text-[#132238]">إدارة وإضافة الفئات</h3>
              </div>
              <button
                type="button"
                onClick={() => setCategoryModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-4 overflow-y-auto overscroll-contain">
              <form onSubmit={handleCreateCategory} className="flex items-center gap-2">
                <input
                  type="text"
                  required
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  placeholder="مثال: برديات أو ملابس أو فضيات..."
                  className="flex-1 px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:placeholder:text-transparent focus:border-[#132238]"
                />
                <button
                  type="submit"
                  disabled={savingCategory}
                  className="px-4 py-2.5 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg disabled:opacity-50 shrink-0 cursor-pointer"
                >
                  {savingCategory ? 'جاري...' : 'إضافة فئة'}
                </button>
              </form>

              {categoryError && (
                <div className="p-2.5 bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg">
                  {categoryError}
                </div>
              )}

              <div className="border border-[#E5E1D8] rounded-xl divide-y divide-[#F0EDE6]">
                {categories.map((cat) => (
                  <div key={cat.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <span className="font-bold text-[#132238]">{cat.name}</span>
                      <span className="text-slate-500 font-mono-num mr-2">({cat.products_count} صنف)</span>
                    </div>
                    {cat.name !== 'عام' ? (
                      <button
                        type="button"
                        disabled={deletingCategoryId === cat.id}
                        onClick={() => handleDeleteCategory(cat.id)}
                        className="text-red-600 hover:text-red-800 p-1 cursor-pointer disabled:opacity-40"
                        title="حذف الفئة (تُعاد الأصناف إلى عام)"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <span className="text-[11px] text-slate-400">افتراضية</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Printable Barcode Sticker Modal */}
      <BarcodePrintModal
        product={barcodePrintProduct}
        onClose={() => setBarcodePrintProduct(null)}
      />

      {/* Camera Barcode & QR Scanner Modal */}
      <BarcodeScannerModal
        open={scannerMode !== null}
        title={scannerMode === 'form' ? 'مسح باركود أو رمز QR للمنتج' : 'البحث أو إضافة صنف بالمسح'}
        description={
          scannerMode === 'form'
            ? 'وجّه الكاميرا نحو الباركود أو رمز QR المطبوع على المنتج لإدخاله في خانة الصنف.'
            : 'وجّه الكاميرا نحو الباركود أو رمز QR لفتح الصنف المسجل أو إضافته كصنف جديد.'
        }
        onScanCode={handleInventoryScan}
        onClose={() => setScannerMode(null)}
      />
    </div>
  );
};
