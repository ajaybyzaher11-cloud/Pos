import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Edit3,
  PackagePlus,
  Phone,
  Plus,
  Printer,
  Search,
  Trash2,
  Truck,
  UserPlus,
  X,
} from 'lucide-react';
import { apiFetch, formatMoney } from '../api.ts';
import { printSupplierOrderInvoice, printSupplierStatement } from '../utils/supplierPrint.ts';
import { SmartNumberInput } from './SmartNumberInput.tsx';
import { getProductDisplayCode } from '../utils/barcode.ts';
import { matchesSearch } from '../utils/search.ts';
import type {
  CategoryItem,
  ProductAdmin,
  ProductSeller,
  SupplierItem,
  SupplierOrderItem,
  SupplierOrderStatus,
  SuppliersDashboardData,
} from '../types.ts';

function normalizeSupplierDigits(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

interface SuppliersViewProps {
  data: SuppliersDashboardData | null;
  products: (ProductAdmin | ProductSeller)[];
  categories: CategoryItem[];
  onRefresh: () => Promise<void>;
}

export const SuppliersView: React.FC<SuppliersViewProps> = ({
  data,
  products,
  categories,
  onRefresh,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | SupplierOrderStatus>('ALL');
  const [supplierFilter, setSupplierFilter] = useState<string>('ALL');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Add/Edit Supplier Modal
  const [supplierModalOpen, setSupplierModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<SupplierItem | null>(null);
  const [supName, setSupName] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supSpecialty, setSupSpecialty] = useState('');
  const [supAddress, setSupAddress] = useState('');
  const [supNotes, setSupNotes] = useState('');
  const [savingSupplier, setSavingSupplier] = useState(false);

  // Add Goods Order / Shipment Modal
  const [orderModalOpen, setOrderModalOpen] = useState(false);
  const [orderSupplierId, setOrderSupplierId] = useState<string>('');
  const [orderProductId, setOrderProductId] = useState<string>('');
  const [orderItemName, setOrderItemName] = useState('');
  const [orderCategory, setOrderCategory] = useState('عام');
  const [orderQty, setOrderQty] = useState('1');
  const [orderUnitCost, setOrderUnitCost] = useState('');
  const [orderPaid, setOrderPaid] = useState('0');
  const [orderStatus, setOrderStatus] = useState<SupplierOrderStatus>('ORDERED');
  const [orderDate, setOrderDate] = useState(new Date().toISOString().slice(0, 10));
  const [orderExpectedDate, setOrderExpectedDate] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [orderRestockProduct, setOrderRestockProduct] = useState(true);
  const [savingOrder, setSavingOrder] = useState(false);

  // Update / Confirm Receipt & Payment Modal
  const [editOrder, setEditOrder] = useState<SupplierOrderItem | null>(null);
  const [editPayNow, setEditPayNow] = useState('');
  const [editManualMode, setEditManualMode] = useState(false);
  const [editPaid, setEditPaid] = useState('');
  const [editStatus, setEditStatus] = useState<SupplierOrderStatus>('ORDERED');
  const [editNotes, setEditNotes] = useState('');
  const [editRestock, setEditRestock] = useState(true);
  const [savingEditOrder, setSavingEditOrder] = useState(false);

  const [deletingId, setDeletingId] = useState<string | null>(null);

  const suppliers = useMemo(() => data?.suppliers ?? [], [data]);
  const orders = useMemo(() => data?.orders ?? [], [data]);
  const totals = data?.totals ?? {
    suppliers_count: 0,
    ordered_shipments_count: 0,
    received_shipments_count: 0,
    ordered_pieces_count: 0,
    received_value_egp: 0,
    total_paid_egp: 0,
    total_balance_due_egp: 0,
  };

  const categoryOptions = useMemo(() => {
    const set = new Set<string>(['عام']);
    for (const c of categories) {
      if (c.name?.trim()) set.add(c.name.trim());
    }
    return Array.from(set);
  }, [categories]);

  useEffect(() => {
    if (supplierFilter !== 'ALL' && !suppliers.some((s) => String(s.id) === supplierFilter)) {
      setSupplierFilter('ALL');
    }
  }, [suppliers, supplierFilter]);

  const filteredSuppliers = useMemo(() => {
    return suppliers.filter((s) =>
      matchesSearch(search, s.name, s.phone, s.specialty, s.address, s.notes)
    );
  }, [suppliers, search]);

  const filteredOrders = useMemo(() => {
    return orders.filter((o) => {
      if (statusFilter !== 'ALL' && o.status !== statusFilter) return false;
      if (supplierFilter !== 'ALL' && String(o.supplier_id) !== supplierFilter) return false;
      const statusArabic = o.status === 'RECEIVED' ? 'تم الاستلام مستلمة' : 'تحت الطلب مطلوبة';
      return matchesSearch(
        search,
        o.id,
        `#${o.id}`,
        o.item_name,
        o.supplier_name,
        o.supplier_phone,
        o.category,
        o.notes,
        o.order_date,
        o.expected_date,
        statusArabic
      );
    });
  }, [orders, statusFilter, supplierFilter, search]);

  const openAddSupplier = () => {
    setEditingSupplier(null);
    setSupName('');
    setSupPhone('');
    setSupSpecialty('');
    setSupAddress('');
    setSupNotes('');
    setFeedback(null);
    setSupplierModalOpen(true);
  };

  const openEditSupplier = (s: SupplierItem) => {
    setEditingSupplier(s);
    setSupName(s.name);
    setSupPhone(s.phone ?? '');
    setSupSpecialty(s.specialty ?? '');
    setSupAddress(s.address ?? '');
    setSupNotes(s.notes ?? '');
    setFeedback(null);
    setSupplierModalOpen(true);
  };

  const handleSaveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supName.trim()) return;
    setFeedback(null);
    setSavingSupplier(true);
    try {
      const payload = {
        name: supName.trim(),
        phone: supPhone.trim(),
        specialty: supSpecialty.trim(),
        address: supAddress.trim(),
        notes: supNotes.trim(),
      };
      if (editingSupplier) {
        await apiFetch(`/api/suppliers/${editingSupplier.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setFeedback({ type: 'success', text: `تم تحديث بيانات المورد "${payload.name}"` });
      } else {
        await apiFetch('/api/suppliers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setFeedback({ type: 'success', text: `تمت إضافة المورد "${payload.name}"` });
      }
      setSupplierModalOpen(false);
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر حفظ بيانات المورد' });
    } finally {
      setSavingSupplier(false);
    }
  };

  const handleDeleteSupplier = async (s: SupplierItem) => {
    setFeedback(null);
    setDeletingId(`sup-${s.id}`);
    try {
      await apiFetch(`/api/suppliers/${s.id}`, { method: 'DELETE' });
      setFeedback({ type: 'success', text: `تم حذف المورد "${s.name}" وسجلاته` });
      if (supplierFilter === String(s.id)) setSupplierFilter('ALL');
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر حذف المورد' });
    } finally {
      setDeletingId(null);
    }
  };

  const openNewOrderModal = (presetSupplierId?: number) => {
    setOrderSupplierId(
      presetSupplierId
        ? String(presetSupplierId)
        : suppliers[0]
          ? String(suppliers[0].id)
          : ''
    );
    setOrderProductId('');
    setOrderItemName('');
    setOrderCategory(categoryOptions[0] ?? 'عام');
    setOrderQty('1');
    setOrderUnitCost('');
    setOrderPaid('0');
    setOrderStatus('ORDERED');
    setOrderDate(new Date().toISOString().slice(0, 10));
    setOrderExpectedDate('');
    setOrderNotes('');
    setOrderRestockProduct(true);
    setFeedback(null);
    setOrderModalOpen(true);
  };

  const handleSelectLinkedProduct = (prodIdStr: string) => {
    setOrderProductId(prodIdStr);
    if (!prodIdStr) return;
    const found = products.find((p) => String(p.id) === prodIdStr);
    if (found) {
      setOrderItemName(found.name);
      setOrderCategory(found.category || 'عام');
      if ('wholesale_price' in found && found.wholesale_price > 0) {
        setOrderUnitCost(String(found.wholesale_price));
      }
    }
  };

  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!orderSupplierId) {
      setFeedback({ type: 'error', text: 'يرجى إضافة أو اختيار مورد أولاً' });
      return;
    }
    setSavingOrder(true);
    try {
      await apiFetch('/api/supplier-orders', {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: Number(orderSupplierId),
          product_id: orderProductId ? Number(orderProductId) : null,
          item_name: orderItemName.trim(),
          category: orderCategory,
          quantity: Number(orderQty || 1),
          unit_cost_egp: Number(orderUnitCost || 0),
          paid_egp: Number(orderPaid || 0),
          status: orderStatus,
          order_date: orderDate,
          expected_date: orderExpectedDate || null,
          notes: orderNotes.trim() || null,
          restock_product: orderRestockProduct,
        }),
      });
      setOrderModalOpen(false);
      setFeedback({
        type: 'success',
        text:
          orderStatus === 'RECEIVED'
            ? 'تم تسجيل البضاعة المستلمة بنجاح'
            : 'تم تسجيل طلب البضاعة من المورد بنجاح',
      });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر حفظ سجل البضاعة' });
    } finally {
      setSavingOrder(false);
    }
  };

  const openEditOrderModal = (order: SupplierOrderItem, presetReceived = false) => {
    setEditOrder(order);
    setEditPayNow('');
    setEditManualMode(false);
    setEditPaid(String(order.paid_egp));
    setEditStatus(presetReceived ? 'RECEIVED' : order.status);
    setEditNotes(order.notes ?? '');
    setEditRestock(Boolean(order.product_id));
    setFeedback(null);
  };

  const handleSaveEditOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editOrder) return;
    setFeedback(null);

    if (editManualMode) {
      const manualNum = Number(normalizeSupplierDigits(editPaid || '0'));
      if (Number.isNaN(manualNum) || manualNum < 0) {
        setFeedback({ type: 'error', text: 'يرجى كتابة مبلغ مدفوع صحيح' });
        return;
      }
    } else {
      const addNum = Number(normalizeSupplierDigits(editPayNow || '0'));
      if (Number.isNaN(addNum) || addNum < 0) {
        setFeedback({ type: 'error', text: 'يرجى كتابة المبلغ المدفوع الآن بشكل صحيح' });
        return;
      }
    }

    setSavingEditOrder(true);
    try {
      const payload = editManualMode
        ? {
            status: editStatus,
            paid_egp: Number(normalizeSupplierDigits(editPaid || '0')),
            notes: editNotes.trim() || null,
            restock_product: editRestock,
          }
        : {
            status: editStatus,
            pay_additional_egp: Number(normalizeSupplierDigits(editPayNow || '0')),
            notes: editNotes.trim() || null,
            restock_product: editRestock,
          };

      await apiFetch(`/api/supplier-orders/${editOrder.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setEditOrder(null);
      setFeedback({ type: 'success', text: 'تم تأكيد الحالة وتسجيل السداد بنجاح' });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر تحديث الطلب' });
    } finally {
      setSavingEditOrder(false);
    }
  };

  const handleDeleteOrder = async (orderId: number) => {
    setFeedback(null);
    setDeletingId(`ord-${orderId}`);
    try {
      await apiFetch(`/api/supplier-orders/${orderId}`, { method: 'DELETE' });
      setFeedback({ type: 'success', text: 'تم حذف سجل البضاعة' });
      await onRefresh();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'تعذر الحذف' });
    } finally {
      setDeletingId(null);
    }
  };

  const computedOrderTotal = Number(orderQty || 0) * Number(orderUnitCost || 0);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#132238]">الموردين والتجار وحركة البضائع</h2>
          <p className="text-sm text-slate-600">
            متابعة التجار والموردين وكل البضائع المطلوبة أو المستلمة وتواريخها وتكلفتها والرصيد المتبقي والربط مع المخزون.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={openAddSupplier}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-[#D8D3C8] hover:border-[#132238] text-[#132238] text-xs font-bold rounded-lg cursor-pointer"
          >
            <UserPlus className="w-4 h-4 text-[#C89B3C]" />
            إضافة مورد / تاجر
          </button>
          <button
            type="button"
            onClick={() => openNewOrderModal()}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg cursor-pointer"
          >
            <PackagePlus className="w-4 h-4 text-[#E5BD67]" />
            تسجيل طلب أو استلام بضاعة
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-3 rounded-xl text-xs font-medium border ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 space-y-1">
          <div className="text-xs font-semibold text-slate-500">الموردين والتجار المسجلين</div>
          <div className="text-xl font-bold text-[#132238] font-mono-num">{totals.suppliers_count} مورد</div>
          <div className="text-xs text-slate-500 font-mono-num">
            {orders.length} إجمالي الطلبات والتوريدات
          </div>
        </div>

        <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 space-y-1">
          <div className="text-xs font-semibold text-slate-500">بضاعة مطلوبة (قيد الانتظار)</div>
          <div className="text-xl font-bold text-amber-700 font-mono-num">
            {totals.ordered_shipments_count} طلبية
          </div>
          <div className="text-xs text-slate-500 font-mono-num">
            بإجمالي {totals.ordered_pieces_count} قطعة قادمة
          </div>
        </div>

        <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 space-y-1">
          <div className="text-xs font-semibold text-slate-500">بضائع مستلمة</div>
          <div className="text-xl font-bold text-emerald-700 font-mono-num">
            {formatMoney(totals.received_value_egp, 'ج.م')}
          </div>
          <div className="text-xs text-slate-500 font-mono-num">
            عبر {totals.received_shipments_count} شحنة مستلمة
          </div>
        </div>

        <div className="bg-white border border-[#E5E1D8] rounded-xl p-4 space-y-1">
          <div className="text-xs font-semibold text-slate-500">المتبقي المستحق للتجار</div>
          <div className="text-xl font-bold text-red-700 font-mono-num">
            {formatMoney(totals.total_balance_due_egp, 'ج.م')}
          </div>
          <div className="text-xs text-slate-500 font-mono-num">
            مدفوع: {formatMoney(totals.total_paid_egp, 'ج.م')}
          </div>
        </div>
      </div>

      {/* Suppliers Directory */}
      <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E5E1D8] bg-[#FAF8F3] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Truck className="w-4 h-4 text-[#C89B3C]" />
            <h3 className="text-sm font-bold text-[#132238]">دليل الموردين والتجار</h3>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث باسم المورد، الهاتف، أو البضاعة..."
              className="w-full pr-9 pl-8 py-1.5 bg-white border border-[#D8D3C8] rounded-lg text-base sm:text-xs focus:outline-none focus:border-[#132238]"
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
        </div>

        {filteredSuppliers.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            لا يوجد موردون مسجلون بعد. اضغط على «إضافة مورد / تاجر» لبدء تسجيل الموردين.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 p-4">
            {filteredSuppliers.map((s) => (
              <div
                key={s.id}
                className={`p-4 rounded-xl border space-y-3 transition-colors ${
                  supplierFilter === String(s.id)
                    ? 'border-[#132238] bg-[#FAF8F3]'
                    : 'border-[#E5E1D8] bg-[#FAF8F3]/50'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() =>
                        setSupplierFilter((prev) => (prev === String(s.id) ? 'ALL' : String(s.id)))
                      }
                      className="font-bold text-sm text-[#132238] hover:underline text-right truncate block cursor-pointer"
                    >
                      {s.name}
                    </button>
                    {s.specialty && <div className="text-xs text-[#9A7222] font-semibold mt-0.5">{s.specialty}</div>}
                    {s.phone && (
                      <div className="text-xs text-slate-600 font-mono-num flex items-center gap-1 mt-1">
                        <Phone className="w-3 h-3 text-slate-400" />
                        <span>{s.phone}</span>
                      </div>
                    )}
                    {s.address && <div className="text-[11px] text-slate-500 mt-0.5">{s.address}</div>}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        void printSupplierStatement(
                          s,
                          orders.filter((ord) => ord.supplier_id === s.id)
                        ).catch((err) =>
                          setFeedback({
                            type: 'error',
                            text: err instanceof Error ? err.message : 'تعذر طباعة كشف الحساب',
                          })
                        )
                      }
                      className="p-1.5 text-slate-500 hover:text-[#132238] rounded-md hover:bg-white cursor-pointer"
                      title="طباعة كشف حساب المورد"
                    >
                      <Printer className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditSupplier(s)}
                      className="p-1.5 text-slate-500 hover:text-[#132238] rounded-md hover:bg-white cursor-pointer"
                      title="تعديل"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === `sup-${s.id}`}
                      onClick={() => handleDeleteSupplier(s)}
                      className="p-1.5 text-red-600 hover:bg-red-50 rounded-md cursor-pointer disabled:opacity-40"
                      title="حذف"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {s.notes && <div className="text-[11px] text-slate-600 bg-white border border-[#E5E1D8] rounded-lg px-2.5 py-1.5">{s.notes}</div>}

                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#E5E1D8] text-[11px] font-mono-num">
                  <div>
                    <div className="text-slate-500">طلبيات</div>
                    <div className="font-bold text-[#132238]">
                      {s.ordered_count} طلب / {s.received_count} استلام
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">الإجمالي</div>
                    <div className="font-bold text-[#132238]">{formatMoney(s.total_cost_egp, 'ج.م')}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">المتبقي</div>
                    <div className={`font-bold ${s.balance_due_egp > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                      {formatMoney(s.balance_due_egp, 'ج.م')}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => openNewOrderModal(s.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#132238] text-white text-[11px] font-bold rounded-lg cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    طلب / استلام بضاعة
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSupplierFilter((prev) => (prev === String(s.id) ? 'ALL' : String(s.id)))
                    }
                    className="text-[11px] font-semibold text-[#132238] hover:underline cursor-pointer"
                  >
                    {supplierFilter === String(s.id) ? 'عرض كل التجار' : 'تصفية بضاعة التاجر'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Goods Orders & Shipments Table */}
      <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E5E1D8] bg-[#FAF8F3] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <PackagePlus className="w-4 h-4 text-[#C89B3C]" />
            <h3 className="text-sm font-bold text-[#132238]">سجل البضائع المطلوبة والمستلمة</h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-white border border-[#E5E1D8] rounded-lg">
              {(
                [
                  { id: 'ALL', label: 'الكل' },
                  { id: 'ORDERED', label: 'مطلوبة' },
                  { id: 'RECEIVED', label: 'مستلمة' },
                ] as const
              ).map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStatusFilter(st.id)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md cursor-pointer ${
                    statusFilter === st.id ? 'bg-[#132238] text-white' : 'text-slate-600'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>

            <select
              value={supplierFilter}
              onChange={(e) => setSupplierFilter(e.target.value)}
              className="px-3 py-1.5 border border-[#D8D3C8] rounded-lg text-xs bg-white text-[#132238] focus:outline-none"
            >
              <option value="ALL">جميع الموردين</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {filteredOrders.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            لا توجد بضائع مطلوبة أو مستلمة مطابقة للتصفية الحالية.
          </div>
        ) : (
          <>
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead>
                  <tr className="border-b border-[#E5E1D8] bg-white text-slate-600">
                    <th className="py-3 px-3 font-semibold">التاريخ</th>
                    <th className="py-3 px-3 font-semibold">المورد / التاجر</th>
                    <th className="py-3 px-3 font-semibold">البضاعة / الصنف</th>
                    <th className="py-3 px-3 font-semibold">الكمية</th>
                    <th className="py-3 px-3 font-semibold">تكلفة القطعة</th>
                    <th className="py-3 px-3 font-semibold">الإجمالي</th>
                    <th className="py-3 px-3 font-semibold">المدفوع / المتبقي</th>
                    <th className="py-3 px-3 font-semibold">الحالة</th>
                    <th className="py-3 px-3 font-semibold">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0EDE6]">
                  {filteredOrders.map((o) => (
                    <tr key={o.id} className="hover:bg-[#FAF8F3]">
                      <td className="py-3 px-3 font-mono-num text-slate-600">
                        <div>{o.order_date}</div>
                        {o.status === 'ORDERED' && o.expected_date && (
                          <div className="text-[10px] text-amber-700">متوقع: {o.expected_date}</div>
                        )}
                        {o.status === 'RECEIVED' && o.received_at && (
                          <div className="text-[10px] text-emerald-700">استُلم: {o.received_at.slice(0, 10)}</div>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-bold text-[#132238]">{o.supplier_name}</div>
                        {o.supplier_phone && <div className="text-[11px] font-mono-num text-slate-500">{o.supplier_phone}</div>}
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-bold text-[#132238]">{o.item_name}</div>
                        <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[11px] text-slate-500">
                          <span className="px-1.5 py-0.5 rounded bg-[#FAF8F3] border border-[#E5E1D8]">{o.category}</span>
                          {o.product_sku && <span className="font-mono-num text-emerald-700">مربوط: {o.product_sku}</span>}
                        </div>
                        {o.notes && <div className="text-[11px] text-slate-500 mt-0.5">{o.notes}</div>}
                      </td>
                      <td className="py-3 px-3 font-mono-num font-bold text-[#132238]">{o.quantity} قطعة</td>
                      <td className="py-3 px-3 font-mono-num text-slate-700">{formatMoney(o.unit_cost_egp, 'ج.م')}</td>
                      <td className="py-3 px-3 font-mono-num font-bold text-[#132238]">
                        {formatMoney(o.total_cost_egp, 'ج.م')}
                      </td>
                      <td className="py-3 px-3 font-mono-num">
                        <div className="text-emerald-700 font-semibold">مدفوع: {formatMoney(o.paid_egp, 'ج.م')}</div>
                        <div className={o.remaining_egp > 0 ? 'text-red-700 font-bold' : 'text-slate-400'}>
                          متبقي: {formatMoney(o.remaining_egp, 'ج.م')}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        {o.status === 'RECEIVED' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 font-bold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            تم الاستلام
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-50 border border-amber-200 text-amber-800 font-bold">
                            <Clock className="w-3.5 h-3.5" />
                            مطلوبة
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-1.5">
                          {o.status === 'ORDERED' ? (
                            <button
                              type="button"
                              onClick={() => openEditOrderModal(o, true)}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md font-bold cursor-pointer whitespace-nowrap"
                            >
                              تأكيد الاستلام
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => openEditOrderModal(o, false)}
                              className="px-2.5 py-1 bg-[#FAF8F3] border border-[#D8D3C8] hover:border-[#132238] text-[#132238] rounded-md font-semibold cursor-pointer whitespace-nowrap"
                            >
                              سداد / تعديل
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              void printSupplierOrderInvoice(o).catch((err) =>
                                setFeedback({
                                  type: 'error',
                                  text: err instanceof Error ? err.message : 'تعذر طباعة فاتورة التوريد',
                                })
                              )
                            }
                            className="p-1.5 text-[#132238] hover:bg-[#FAF8F3] border border-[#E5E1D8] rounded-md cursor-pointer"
                            title="طباعة فاتورة التوريد"
                          >
                            <Printer className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={deletingId === `ord-${o.id}`}
                            onClick={() => handleDeleteOrder(o.id)}
                            className="p-1.5 text-red-600 hover:bg-red-50 rounded-md cursor-pointer disabled:opacity-40"
                            title="حذف"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="lg:hidden divide-y divide-[#F0EDE6]">
              {filteredOrders.map((o) => (
                <div key={o.id} className="p-4 space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-sm text-[#132238]">{o.item_name}</div>
                      <div className="text-slate-600">
                        المورد: <strong>{o.supplier_name}</strong> · {o.category}
                      </div>
                    </div>
                    {o.status === 'RECEIVED' ? (
                      <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 font-bold shrink-0">
                        تم الاستلام
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 font-bold shrink-0">
                        مطلوبة
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-3 font-mono-num text-slate-700">
                    <span>الكمية: {o.quantity}</span>
                    <span>الإجمالي: {formatMoney(o.total_cost_egp, 'ج.م')}</span>
                    <span className="text-emerald-700">مدفوع: {formatMoney(o.paid_egp, 'ج.م')}</span>
                    <span className={o.remaining_egp > 0 ? 'text-red-700 font-bold' : 'text-slate-400'}>
                      متبقي: {formatMoney(o.remaining_egp, 'ج.م')}
                    </span>
                  </div>
                  {o.notes && <div className="text-slate-500">{o.notes}</div>}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {o.status === 'ORDERED' ? (
                      <button
                        type="button"
                        onClick={() => openEditOrderModal(o, true)}
                        className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg font-bold cursor-pointer"
                      >
                        تأكيد الاستلام والسداد
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openEditOrderModal(o, false)}
                        className="px-3 py-1.5 border border-[#D8D3C8] rounded-lg font-semibold text-[#132238] cursor-pointer"
                      >
                        سداد / تعديل
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        void printSupplierOrderInvoice(o).catch((err) =>
                          setFeedback({
                            type: 'error',
                            text: err instanceof Error ? err.message : 'تعذر طباعة فاتورة التوريد',
                          })
                        )
                      }
                      className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#FAF8F3] border border-[#D8D3C8] text-[#132238] rounded-lg font-semibold cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      فاتورة
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === `ord-${o.id}`}
                      onClick={() => handleDeleteOrder(o.id)}
                      className="px-3 py-1.5 border border-red-200 bg-red-50 text-red-700 rounded-lg font-semibold cursor-pointer"
                    >
                      حذف
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Add / Edit Supplier Modal */}
      {supplierModalOpen && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] max-h-[90dvh] flex flex-col overflow-hidden my-auto">
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-[#E5E1D8]">
              <h3 className="text-base font-bold text-[#132238]">
                {editingSupplier ? 'تعديل بيانات المورد / التاجر' : 'إضافة مورد / تاجر جديد'}
              </h3>
              <button
                type="button"
                onClick={() => setSupplierModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveSupplier} className="p-4 sm:p-5 space-y-3.5 overflow-y-auto overscroll-contain">
              <div>
                <label className="block text-xs font-semibold text-[#132238] mb-1">اسم المورد أو التاجر *</label>
                <input
                  type="text"
                  required
                  value={supName}
                  onChange={(e) => setSupName(e.target.value)}
                  placeholder="مثال: مصنع النيل للألاباستر / الحاج محمود"
                  className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:placeholder:text-transparent focus:border-[#132238]"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">رقم الهاتف</label>
                  <input
                    type="text"
                    value={supPhone}
                    onChange={(e) => setSupPhone(e.target.value)}
                    placeholder="مثال: 010..."
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num focus:outline-none focus:placeholder:text-transparent focus:border-[#132238]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">التخصص / نوع البضاعة</label>
                  <input
                    type="text"
                    value={supSpecialty}
                    onChange={(e) => setSupSpecialty(e.target.value)}
                    placeholder="مثال: برديات / فضيات / عطور"
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:placeholder:text-transparent focus:border-[#132238]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#132238] mb-1">العنوان / المحافظة</label>
                <input
                  type="text"
                  value={supAddress}
                  onChange={(e) => setSupAddress(e.target.value)}
                  placeholder="مثال: خان الخليلي - القاهرة"
                  className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:placeholder:text-transparent focus:border-[#132238]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#132238] mb-1">ملاحظات عن التعامل</label>
                <textarea
                  rows={2}
                  value={supNotes}
                  onChange={(e) => setSupNotes(e.target.value)}
                  placeholder="مواعيد التسليم، طريقة السداد..."
                  className="w-full px-3 py-2 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:placeholder:text-transparent focus:border-[#132238]"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#F0EDE6]">
                <button
                  type="button"
                  onClick={() => setSupplierModalOpen(false)}
                  className="px-4 py-2 border border-[#D8D3C8] rounded-lg text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={savingSupplier}
                  className="px-5 py-2 bg-[#132238] text-white rounded-lg text-xs font-bold hover:bg-[#1C3150] disabled:opacity-50 cursor-pointer"
                >
                  {savingSupplier ? 'جاري الحفظ...' : 'حفظ المورد'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Goods Order / Received Shipment Modal */}
      {orderModalOpen && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-lg bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] max-h-[92dvh] flex flex-col overflow-hidden my-auto">
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-[#E5E1D8] shrink-0">
              <h3 className="text-base font-bold text-[#132238]">تسجيل بضاعة مطلوبة أو مستلمة من مورد</h3>
              <button
                type="button"
                onClick={() => setOrderModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateOrder} className="p-4 sm:p-5 space-y-3.5 overflow-y-auto overscroll-contain pb-8">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">المورد / التاجر *</label>
                  <select
                    required
                    value={orderSupplierId}
                    onChange={(e) => setOrderSupplierId(e.target.value)}
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-sm bg-white focus:outline-none focus:border-[#132238]"
                  >
                    <option value="">اختر المورد...</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">حالة البضاعة *</label>
                  <select
                    value={orderStatus}
                    onChange={(e) => setOrderStatus(e.target.value as SupplierOrderStatus)}
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-sm bg-white focus:outline-none focus:border-[#132238]"
                  >
                    <option value="ORDERED">طلبية مطلوبة (لم تصل بعد)</option>
                    <option value="RECEIVED">بضاعة مستلمة الآن</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#132238] mb-1">
                  ربط بصنف حالي في المخزون (اختياري)
                </label>
                <select
                  value={orderProductId}
                  onChange={(e) => handleSelectLinkedProduct(e.target.value)}
                  className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-sm bg-white focus:outline-none focus:border-[#132238]"
                >
                  <option value="">صنف جديد / غير مربوط بصنف حالي</option>
                  {products.map((p) => {
                    const code = getProductDisplayCode(p.sku, p.barcode);
                    return (
                      <option key={p.id} value={p.id}>
                        {p.name}{code ? ` (${code})` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">اسم البضاعة / الصنف *</label>
                  <input
                    type="text"
                    required
                    value={orderItemName}
                    onChange={(e) => setOrderItemName(e.target.value)}
                    placeholder="مثال: بردية فرعونية كبيرة"
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:placeholder:text-transparent focus:border-[#132238]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">الفئة</label>
                  <select
                    value={orderCategory}
                    onChange={(e) => setOrderCategory(e.target.value)}
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-sm bg-white focus:outline-none focus:border-[#132238]"
                  >
                    {categoryOptions.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">الكمية (قطعة) *</label>
                  <SmartNumberInput
                    min="1"
                    required
                    restoreOnBlurIfEmpty={true}
                    value={orderQty}
                    onValueChange={setOrderQty}
                    placeholder="1"
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num focus:outline-none focus:border-[#132238]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">سعر القطعة جملة (ج.م)</label>
                  <SmartNumberInput
                    min="0"
                    step="any"
                    value={orderUnitCost}
                    onValueChange={setOrderUnitCost}
                    placeholder="0"
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num focus:outline-none focus:border-[#132238]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">المدفوع للمورد (ج.م)</label>
                  <SmartNumberInput
                    min="0"
                    step="any"
                    value={orderPaid}
                    onValueChange={setOrderPaid}
                    placeholder="0"
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num focus:outline-none focus:border-[#132238]"
                  />
                </div>
              </div>

              <div className="p-3 rounded-lg bg-[#FAF8F3] border border-[#E5E1D8] flex items-center justify-between text-xs font-mono-num">
                <span>الإجمالي الكلي للطلبية:</span>
                <strong className="text-sm text-[#132238]">{formatMoney(computedOrderTotal, 'ج.م')}</strong>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">تاريخ الطلب / التوريد</label>
                  <input
                    type="date"
                    value={orderDate}
                    onChange={(e) => setOrderDate(e.target.value)}
                    className="w-full px-3 py-2 border border-[#D8D3C8] rounded-lg text-sm font-mono-num focus:outline-none focus:border-[#132238]"
                  />
                </div>
                {orderStatus === 'ORDERED' && (
                  <div>
                    <label className="block text-xs font-semibold text-[#132238] mb-1">تاريخ الوصول المتوقع</label>
                    <input
                      type="date"
                      value={orderExpectedDate}
                      onChange={(e) => setOrderExpectedDate(e.target.value)}
                      className="w-full px-3 py-2 border border-[#D8D3C8] rounded-lg text-sm font-mono-num focus:outline-none focus:border-[#132238]"
                    />
                  </div>
                )}
              </div>

              {orderStatus === 'RECEIVED' && orderProductId && (
                <label className="flex items-center gap-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={orderRestockProduct}
                    onChange={(e) => setOrderRestockProduct(e.target.checked)}
                    className="w-4 h-4 rounded"
                  />
                  إضافة الكمية تلقائياً إلى رصيد الصنف في المخزون وتحديث سعر الجملة
                </label>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#132238] mb-1">ملاحظات الشحنة</label>
                <textarea
                  rows={2}
                  value={orderNotes}
                  onChange={(e) => setOrderNotes(e.target.value)}
                  placeholder="تفاصيل التغليف، الفاتورة الورقية، العربون..."
                  className="w-full px-3 py-2 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:placeholder:text-transparent focus:border-[#132238]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#F0EDE6]">
                <button
                  type="button"
                  onClick={() => setOrderModalOpen(false)}
                  className="px-4 py-2 border border-[#D8D3C8] rounded-lg text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={savingOrder}
                  className="px-5 py-2 bg-[#132238] text-white rounded-lg text-xs font-bold hover:bg-[#1C3150] disabled:opacity-50 cursor-pointer"
                >
                  {savingOrder ? 'جاري الحفظ...' : 'حفظ السجل'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Update Order Status / Confirm Delivery / Payment Modal */}
      {editOrder && (() => {
        const payAddNum = Math.max(0, Number(normalizeSupplierDigits(editPayNow || '0')) || 0);
        const manualNum = Math.max(0, Number(normalizeSupplierDigits(editPaid || '0')) || 0);
        const projectedTotalPaid = editManualMode
          ? Math.min(editOrder.total_cost_egp, manualNum)
          : Math.min(editOrder.total_cost_egp, editOrder.paid_egp + payAddNum);
        const projectedRemaining = Math.max(0, editOrder.total_cost_egp - projectedTotalPaid);

        return (
          <div className="fixed inset-0 bg-black/45 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
            <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] max-h-[92dvh] flex flex-col overflow-hidden my-auto">
              <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-[#E5E1D8] shrink-0">
                <h3 className="text-base font-bold text-[#132238]">
                  {editStatus === 'RECEIVED' && editOrder.status === 'ORDERED'
                    ? 'تأكيد استلام البضاعة وسداد المتبقي'
                    : 'سداد المبلغ المتبقي وتحديث الشحنة'}
                </h3>
                <button
                  type="button"
                  onClick={() => setEditOrder(null)}
                  className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleSaveEditOrder} className="p-4 sm:p-5 space-y-4 overflow-y-auto overscroll-contain">
                {/* Summary Header */}
                <div className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8] text-xs space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-sm text-[#132238]">
                        {editOrder.item_name} ({editOrder.quantity} قطعة)
                      </div>
                      <div className="text-slate-600 mt-0.5">المورد: {editOrder.supplier_name}</div>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#E5E1D8] font-mono-num">
                    <div>
                      <div className="text-[11px] text-slate-500">التكلفة الكلية</div>
                      <div className="font-bold text-[#132238]">{formatMoney(editOrder.total_cost_egp, 'ج.م')}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500">المدفوع مسبقاً</div>
                      <div className="font-bold text-emerald-700">{formatMoney(editOrder.paid_egp, 'ج.م')}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500">المتبقي حالياً</div>
                      <div className={`font-bold ${editOrder.remaining_egp > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                        {formatMoney(editOrder.remaining_egp, 'ج.م')}
                      </div>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1.5">حالة الشحنة</label>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as SupplierOrderStatus)}
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm bg-white focus:outline-none focus:border-[#132238]"
                  >
                    <option value="ORDERED">مطلوبة (قيد الانتظار)</option>
                    <option value="RECEIVED">تم الاستلام</option>
                  </select>
                </div>

                {!editManualMode ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="block text-xs font-bold text-[#132238]">
                        المبلغ المدفوع الآن عند الاستلام / السداد (ج.م)
                      </label>
                      <button
                        type="button"
                        onClick={() => setEditManualMode(true)}
                        className="text-[11px] font-semibold text-[#9A7222] hover:underline cursor-pointer"
                      >
                        تعديل الإجمالي يدوياً
                      </button>
                    </div>

                    {editOrder.remaining_egp > 0 && (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEditPayNow(String(editOrder.remaining_egp))}
                          className="px-3 py-1.5 rounded-lg bg-emerald-50 border border-emerald-300 hover:bg-emerald-100 text-emerald-800 text-xs font-bold cursor-pointer font-mono-num"
                        >
                          سداد المتبقي بالكامل ({formatMoney(editOrder.remaining_egp, 'ج.م')})
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditPayNow('0')}
                          className="px-3 py-1.5 rounded-lg bg-[#FAF8F3] border border-[#D8D3C8] text-slate-700 text-xs font-semibold cursor-pointer"
                        >
                          بدون دفع الآن (0)
                        </button>
                      </div>
                    )}

                    <input
                      type="text"
                      inputMode="decimal"
                      value={editPayNow}
                      onChange={(e) => {
                        const clean = normalizeSupplierDigits(e.target.value).replace(/[^\d.]/g, '');
                        setEditPayNow(clean);
                      }}
                      placeholder={
                        editOrder.remaining_egp > 0
                          ? `اكتب المبلغ المسدد الآن (المتبقي ${editOrder.remaining_egp})`
                          : 'تم السداد بالكامل (0)'
                      }
                      className="w-full px-3 py-2.5 bg-white border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num text-[#132238] focus:outline-none focus:border-[#132238]"
                    />

                    <div className="p-2.5 rounded-lg bg-[#FAF8F3] border border-[#E5E1D8] flex flex-wrap items-center justify-between gap-2 text-xs font-mono-num">
                      <span className="text-emerald-700 font-semibold">
                        إجمالي المدفوع بعد الحفظ: {formatMoney(projectedTotalPaid, 'ج.م')}
                      </span>
                      <span className={projectedRemaining > 0 ? 'text-red-700 font-bold' : 'text-emerald-700 font-bold'}>
                        المتبقي النهائي: {formatMoney(projectedRemaining, 'ج.م')}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="block text-xs font-bold text-[#132238]">
                        تعديل إجمالي المبلغ المدفوع حتى الآن (ج.م)
                      </label>
                      <button
                        type="button"
                        onClick={() => setEditManualMode(false)}
                        className="text-[11px] font-semibold text-[#132238] hover:underline cursor-pointer"
                      >
                        العودة لإدخال دفعة جديدة
                      </button>
                    </div>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={editPaid}
                      onChange={(e) => {
                        const clean = normalizeSupplierDigits(e.target.value).replace(/[^\d.]/g, '');
                        setEditPaid(clean);
                      }}
                      className="w-full px-3 py-2.5 bg-white border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num text-[#132238] focus:outline-none focus:border-[#132238]"
                    />
                    <div className="text-xs text-slate-600 font-mono-num">
                      المتبقي بعد التعديل: {formatMoney(projectedRemaining, 'ج.م')}
                    </div>
                  </div>
                )}

                {editOrder.status === 'ORDERED' && editStatus === 'RECEIVED' && editOrder.product_id && (
                  <label className="flex items-center gap-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editRestock}
                      onChange={(e) => setEditRestock(e.target.checked)}
                      className="w-4 h-4 rounded shrink-0"
                    />
                    إضافة {editOrder.quantity} قطعة إلى المخزون تلقائياً
                  </label>
                )}

                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1.5">ملاحظات</label>
                  <textarea
                    rows={2}
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    placeholder="ملاحظات الاستلام أو السداد..."
                    className="w-full px-3 py-2 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:border-[#132238]"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#F0EDE6] sticky bottom-0 bg-white">
                  <button
                    type="button"
                    onClick={() => setEditOrder(null)}
                    className="px-4 py-2.5 border border-[#D8D3C8] rounded-lg text-xs font-semibold cursor-pointer"
                  >
                    إلغاء
                  </button>
                  <button
                    type="submit"
                    disabled={savingEditOrder}
                    className="px-5 py-2.5 bg-[#132238] text-white rounded-lg text-xs font-bold hover:bg-[#1C3150] disabled:opacity-50 cursor-pointer"
                  >
                    {savingEditOrder
                      ? 'جاري الحفظ...'
                      : editStatus === 'RECEIVED' && editOrder.status === 'ORDERED'
                        ? 'تأكيد الاستلام والسداد'
                        : 'حفظ التحديث'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
