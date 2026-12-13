import React, { useState } from 'react';
import { Edit3, Plus, Shield, Trash2, UserCheck, UserX, X } from 'lucide-react';
import { apiFetch, formatMoney } from '../api.ts';
import { SmartNumberInput } from './SmartNumberInput.tsx';
import { UserAvatar } from './UserAvatar.tsx';
import {
  DEFAULT_SELLER_PERMISSIONS,
  getUserRoleDisplay,
  type PublicUser,
  type SellerPermissions,
  type UserRole,
} from '../types.ts';

interface UsersViewProps {
  currentUser: PublicUser;
  users: PublicUser[];
  onRefresh: () => Promise<void>;
}

type RoleFormMode = 'SELLER' | 'CUSTOM' | 'ADMIN';

const PERMISSION_LABELS: Array<{ key: keyof SellerPermissions; label: string }> = [
  { key: 'can_sell', label: 'تسجيل عمليات البيع (الكاشير)' },
  { key: 'can_view_stock', label: 'الاطلاع على كميات المخزون بالأرقام' },
  { key: 'can_report_damage', label: 'تسجيل الهالك (القطع المكسورة أو التالفة)' },
  { key: 'can_request_return', label: 'طلب استرجاع قطعة وتأكيد استلامها' },
  { key: 'can_use_notes_chat', label: 'استخدام الملاحظات والمحادثة الفورية' },
];

const CUSTOM_ROLE_PRESETS: Array<{ label: string; isNonSales?: boolean }> = [
  { label: 'مختص بالنظافة', isNonSales: true },
  { label: 'أمين مخزن', isNonSales: true },
  { label: 'كاشير' },
  { label: 'مسؤول شحن واستلام', isNonSales: true },
  { label: 'أمن واستقبال', isNonSales: true },
];

function getPaySummaryLabel(u: PublicUser): string {
  if (u.role !== 'SELLER') return 'إدارة';
  const hasSal = Boolean(u.has_salary) || (u.fixed_salary ?? 0) > 0;
  const hasComm = Boolean(u.has_commission) || (u.commission_rate ?? 0) > 0;
  if (hasSal && hasComm) return 'مرتب + عمولة';
  if (hasSal) return 'مرتب ثابت';
  if (hasComm) return 'عمولة فقط';
  return 'بدون أجر مسجل';
}

export const UsersView: React.FC<UsersViewProps> = ({ currentUser, users, onRefresh }) => {
  const isSuperAdmin = currentUser.role === 'SUPER_ADMIN';
  const [modalOpen, setModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<PublicUser | null>(null);

  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [roleMode, setRoleMode] = useState<RoleFormMode>('SELLER');
  const [jobTitle, setJobTitle] = useState('');
  const [hasSalary, setHasSalary] = useState(false);
  const [hasCommission, setHasCommission] = useState(true);
  const [commissionRate, setCommissionRate] = useState('5');
  const [fixedSalary, setFixedSalary] = useState('0');
  const [perms, setPerms] = useState<SellerPermissions>(DEFAULT_SELLER_PERMISSIONS);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteConfirmUser, setDeleteConfirmUser] = useState<PublicUser | null>(null);
  const [deleting, setDeleting] = useState(false);

  const openCreateModal = () => {
    setEditingUser(null);
    setName('');
    setUsername('');
    setPassword('');
    setRoleMode('SELLER');
    setJobTitle('');
    setHasSalary(false);
    setHasCommission(true);
    setCommissionRate('5');
    setFixedSalary('0');
    setPerms(DEFAULT_SELLER_PERMISSIONS);
    setError(null);
    setModalOpen(true);
  };

  const openEditModal = (u: PublicUser) => {
    setEditingUser(u);
    setName(u.name);
    setUsername(u.username);
    setPassword('');
    const customTitle = u.job_title?.trim() ?? '';
    if (u.role === 'ADMIN') {
      setRoleMode('ADMIN');
    } else if (customTitle) {
      setRoleMode('CUSTOM');
    } else {
      setRoleMode('SELLER');
    }
    setJobTitle(customTitle);
    const uHasSal = Boolean(u.has_salary) || Number(u.fixed_salary ?? 0) > 0;
    const uHasComm = Boolean(u.has_commission) || Number(u.commission_rate ?? 0) > 0;
    setHasSalary(uHasSal);
    setHasCommission(uHasComm);
    setCommissionRate(String(u.commission_rate ?? 0));
    setFixedSalary(String(u.fixed_salary ?? 0));
    setPerms(u.custom_permissions);
    setError(null);
    setModalOpen(true);
  };

  const handleRoleModeChange = (nextMode: RoleFormMode) => {
    setRoleMode(nextMode);
    if (nextMode === 'SELLER') {
      setJobTitle('');
      if (!editingUser) {
        setPerms(DEFAULT_SELLER_PERMISSIONS);
      }
    } else if (nextMode === 'CUSTOM' && !editingUser && !hasSalary && !hasCommission) {
      setHasSalary(true);
    }
  };

  const handleSelectPreset = (preset: { label: string; isNonSales?: boolean }) => {
    setRoleMode('CUSTOM');
    setJobTitle(preset.label);
    if (preset.isNonSales && !editingUser) {
      setHasSalary(true);
      setHasCommission(false);
      setCommissionRate('0');
      setPerms({
        can_sell: false,
        can_view_stock: preset.label === 'أمين مخزن' || preset.label === 'مسؤول شحن واستلام',
        can_report_damage: preset.label === 'أمين مخزن',
        can_request_return: false,
        can_use_notes_chat: true,
      });
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (roleMode === 'CUSTOM' && !jobTitle.trim()) {
      setError('يرجى كتابة اسم الدور المخصص (مثل: مختص بالنظافة أو أمين مخزن)');
      return;
    }

    const parsedCommission = hasCommission && commissionRate !== '' ? Number(commissionRate) : 0;
    const parsedSalary = hasSalary && fixedSalary !== '' ? Number(fixedSalary) : 0;

    if (roleMode !== 'ADMIN') {
      if (hasSalary && (!Number.isFinite(parsedSalary) || parsedSalary <= 0)) {
        setError('يرجى إدخال قيمة المرتب الشهري الثابت بالجنيه المصري');
        return;
      }
      if (hasCommission && (!Number.isFinite(parsedCommission) || parsedCommission <= 0 || parsedCommission > 100)) {
        setError('يرجى إدخال نسبة عمولة صحيحة بين 0.1% و 100%');
        return;
      }
    }

    const backendRole: UserRole = roleMode === 'ADMIN' ? 'ADMIN' : 'SELLER';
    const finalJobTitle =
      roleMode === 'CUSTOM'
        ? jobTitle.trim()
        : roleMode === 'ADMIN'
          ? jobTitle.trim() || null
          : null;

    setSaving(true);
    try {
      if (editingUser) {
        await apiFetch(`/api/users/${editingUser.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: name.trim(),
            role: isSuperAdmin ? backendRole : undefined,
            job_title: finalJobTitle,
            has_salary: backendRole === 'SELLER' ? hasSalary : false,
            has_commission: backendRole === 'SELLER' ? hasCommission : false,
            commission_rate: parsedCommission,
            fixed_salary: parsedSalary,
            custom_permissions: perms,
            password: password || undefined,
          }),
        });
      } else {
        await apiFetch('/api/users', {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim(),
            username: username.trim(),
            password,
            role: backendRole,
            job_title: finalJobTitle,
            has_salary: backendRole === 'SELLER' ? hasSalary : false,
            has_commission: backendRole === 'SELLER' ? hasCommission : false,
            commission_rate: parsedCommission,
            fixed_salary: parsedSalary,
            custom_permissions: perms,
          }),
        });
      }
      setModalOpen(false);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ الحساب');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (u: PublicUser) => {
    setError(null);
    try {
      await apiFetch(`/api/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !u.is_active }),
      });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث حالة الحساب');
    }
  };

  const handlePermanentDelete = async (target: PublicUser) => {
    setError(null);
    setDeleting(true);
    try {
      await apiFetch(`/api/users/${target.id}`, { method: 'DELETE' });
      setDeleteConfirmUser(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف الحساب نهائياً');
    } finally {
      setDeleting(false);
    }
  };

  const activePayBadgeText =
    hasSalary && hasCommission
      ? 'مرتب شهري ثابت + عمولة معاً'
      : hasSalary
        ? 'مرتب شهري ثابت فقط'
        : hasCommission
          ? 'عمولة فقط'
          : 'بدون مرتب أو عمولة';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#132238]">هيكل الحسابات والصلاحيات</h2>
          <p className="text-sm text-slate-600">
            {isSuperAdmin
              ? 'يمكنك إنشاء حسابات بائعين أو أدوار مخصصة (مثل مختص بالنظافة أو أمين مخزن) وتحديد نظام الأجر (مرتب أو عمولة أو كلاهما).'
              : 'يمكنك إدارة حسابات الطاقم وتحديد الدور المخصص ونظام الأجر (مرتب / عمولة) وتخصيص الصلاحيات.'}
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          إضافة حساب جديد
        </button>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">{error}</div>
      )}

      <div className="bg-white border border-[#E5E1D8] rounded-xl overflow-hidden">
        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-sm text-right">
            <thead>
              <tr className="border-b border-[#E5E1D8] bg-[#FAF8F3] text-xs text-slate-600">
                <th className="py-3 px-4 font-semibold">الاسم</th>
                <th className="py-3 px-4 font-semibold">اسم المستخدم</th>
                <th className="py-3 px-4 font-semibold">الدور الوظيفي</th>
                <th className="py-3 px-4 font-semibold">نظام الأجر</th>
                <th className="py-3 px-4 font-semibold">الراتب الثابت</th>
                <th className="py-3 px-4 font-semibold">نسبة العمولة</th>
                <th className="py-3 px-4 font-semibold">الحالة</th>
                <th className="py-3 px-4 font-semibold">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0EDE6]">
              {users.map((u) => {
                const canEdit =
                  u.role !== 'SUPER_ADMIN' && u.id !== currentUser.id && (isSuperAdmin || u.role === 'SELLER');
                const canHardDelete = u.role !== 'SUPER_ADMIN' && u.id !== currentUser.id;
                const showSalary = u.role === 'SELLER' && (Boolean(u.has_salary) || (u.fixed_salary ?? 0) > 0);
                const showComm = u.role === 'SELLER' && (Boolean(u.has_commission) || (u.commission_rate ?? 0) > 0);
                return (
                  <tr key={u.id} className="hover:bg-[#FAF8F3]">
                    <td className="py-3 px-4 font-bold text-[#132238]">
                      <div className="flex items-center gap-2.5">
                        <UserAvatar name={u.name} avatarUrl={u.avatar_url} size="sm" />
                        <span>{u.name}</span>
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono-num text-slate-600">{u.username}</td>
                    <td className="py-3 px-4 text-xs font-semibold">
                      {u.role === 'SUPER_ADMIN' ? (
                        <span className="inline-flex items-center gap-1 text-[#9A7222]">
                          <Shield className="w-3.5 h-3.5" />
                          الأدمن الأساسي (Owner)
                        </span>
                      ) : (
                        <span className={u.role === 'ADMIN' ? 'text-[#132238] font-bold' : 'text-slate-700'}>
                          {getUserRoleDisplay(u)}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs font-semibold text-slate-700">
                      {getPaySummaryLabel(u)}
                    </td>
                    <td className="py-3 px-4 font-mono-num text-[#132238] font-semibold">
                      {showSalary ? formatMoney(u.fixed_salary ?? 0, 'ج.م') : '—'}
                    </td>
                    <td className="py-3 px-4 font-mono-num text-slate-700">
                      {showComm ? `${u.commission_rate}%` : '—'}
                    </td>
                    <td className="py-3 px-4 text-xs font-semibold">
                      {u.is_active ? (
                        <span className="text-emerald-700">نشط</span>
                      ) : (
                        <span className="text-red-700">معطل</span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {canEdit || canHardDelete ? (
                        <div className="flex items-center gap-2">
                          {canEdit && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditModal(u)}
                                className="p-1.5 text-slate-600 hover:text-[#132238] rounded-md hover:bg-slate-100 cursor-pointer"
                                title="تعديل الحساب والصلاحيات"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => toggleActive(u)}
                                className={`p-1.5 rounded-md cursor-pointer ${
                                  u.is_active
                                    ? 'text-amber-600 hover:bg-amber-50'
                                    : 'text-emerald-600 hover:bg-emerald-50'
                                }`}
                                title={u.is_active ? 'تعطيل الحساب' : 'تفعيل الحساب'}
                              >
                                {u.is_active ? <UserX className="w-4 h-4" /> : <UserCheck className="w-4 h-4" />}
                              </button>
                            </>
                          )}
                          {canHardDelete && (
                            <button
                              type="button"
                              onClick={() => setDeleteConfirmUser(u)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-md text-xs font-semibold cursor-pointer"
                              title="حذف الحساب نهائياً"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>حذف نهائي</span>
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">
                          {u.role === 'SUPER_ADMIN' ? 'محمي (صاحب البازار)' : 'حسابك الحالي'}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards */}
        <div className="md:hidden divide-y divide-[#F0EDE6]">
          {users.map((u) => {
            const canEdit =
              u.role !== 'SUPER_ADMIN' && u.id !== currentUser.id && (isSuperAdmin || u.role === 'SELLER');
            const canHardDelete = u.role !== 'SUPER_ADMIN' && u.id !== currentUser.id;
            const showSalary = u.role === 'SELLER' && (Boolean(u.has_salary) || (u.fixed_salary ?? 0) > 0);
            const showComm = u.role === 'SELLER' && (Boolean(u.has_commission) || (u.commission_rate ?? 0) > 0);
            return (
              <div key={u.id} className="p-4 space-y-2.5 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <UserAvatar name={u.name} avatarUrl={u.avatar_url} size="sm" />
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-[#132238] truncate">{u.name}</div>
                      <div className="font-mono-num text-slate-500">@{u.username}</div>
                    </div>
                  </div>
                  <span className={`font-bold ${u.is_active ? 'text-emerald-700' : 'text-red-700'}`}>
                    {u.is_active ? 'نشط' : 'معطل'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2.5 text-slate-700">
                  <span className="font-bold text-[#132238]">{getUserRoleDisplay(u)}</span>
                  <span className="text-slate-400">·</span>
                  <span>{getPaySummaryLabel(u)}</span>
                  {showSalary && (
                    <span className="font-mono-num font-semibold text-[#132238]">
                      · راتب: {formatMoney(u.fixed_salary ?? 0, 'ج.م')}
                    </span>
                  )}
                  {showComm && <span className="font-mono-num">· عمولة: {u.commission_rate}%</span>}
                </div>
                {canEdit || canHardDelete ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {canEdit && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditModal(u)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#D8D3C8] rounded-lg font-semibold text-[#132238] cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          تعديل
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleActive(u)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#D8D3C8] rounded-lg font-semibold text-slate-700 cursor-pointer"
                        >
                          {u.is_active ? 'تعطيل' : 'تفعيل'}
                        </button>
                      </>
                    )}
                    {canHardDelete && (
                      <button
                        type="button"
                        onClick={() => setDeleteConfirmUser(u)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 border border-red-200 bg-red-50 rounded-lg font-semibold text-red-700 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        حذف نهائي
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="text-slate-400">
                    {u.role === 'SUPER_ADMIN' ? 'محمي (صاحب البازار)' : 'حسابك الحالي'}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Add / Edit User Modal */}
      {modalOpen && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-lg bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] overflow-hidden max-h-[92dvh] flex flex-col my-auto">
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 sm:py-4 border-b border-[#E5E1D8] shrink-0">
              <h3 className="text-base font-bold text-[#132238]">
                {editingUser ? `تعديل حساب: ${editingUser.name}` : 'إنشاء حساب جديد'}
              </h3>
              <button onClick={() => setModalOpen(false)} className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSave} className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4 pb-8">
              {error && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg">{error}</div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4">
                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">الاسم</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="مثال: شنودة / أحمد"
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm focus:outline-none focus:border-[#132238] focus:placeholder:text-transparent"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">اسم المستخدم</label>
                  <input
                    type="text"
                    required
                    disabled={Boolean(editingUser)}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    dir="ltr"
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm text-right disabled:bg-slate-100 focus:outline-none focus:border-[#132238]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">
                    {editingUser ? 'كلمة مرور جديدة (اختياري)' : 'كلمة المرور'}
                  </label>
                  <input
                    type="password"
                    required={!editingUser}
                    minLength={editingUser ? 0 : 6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    dir="ltr"
                    placeholder="••••••••"
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm text-right focus:outline-none focus:border-[#132238]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#132238] mb-1">الدور في النظام</label>
                  <select
                    value={roleMode}
                    disabled={roleMode === 'ADMIN' && !isSuperAdmin}
                    onChange={(e) => handleRoleModeChange(e.target.value as RoleFormMode)}
                    className="w-full px-3 py-2.5 border border-[#D8D3C8] rounded-lg text-base sm:text-sm bg-white disabled:bg-slate-100 focus:outline-none focus:border-[#132238]"
                  >
                    <option value="SELLER">بائع (Seller)</option>
                    <option value="CUSTOM">دور مخصص (مختص نظافة، مخزن، إلخ...)</option>
                    {isSuperAdmin && <option value="ADMIN">أدمن معين (Admin)</option>}
                  </select>
                </div>
              </div>

              {/* Custom Role Title Input */}
              {roleMode === 'CUSTOM' && (
                <div className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8] space-y-2.5">
                  <div>
                    <label className="block text-xs font-bold text-[#132238] mb-1">
                      اكتب الدور الوظيفي المخصص *
                    </label>
                    <input
                      type="text"
                      required
                      value={jobTitle}
                      onChange={(e) => setJobTitle(e.target.value)}
                      placeholder="مثال: مختص بالنظافة / أمين مخزن / كاشير"
                      className="w-full px-3 py-2.5 bg-white border border-[#D8D3C8] rounded-lg text-base sm:text-sm text-[#132238] focus:outline-none focus:border-[#132238] focus:placeholder:text-transparent"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-slate-500 font-semibold">اختيار سريع:</span>
                    {CUSTOM_ROLE_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => handleSelectPreset(preset)}
                        className={`px-2.5 py-1 rounded-md border font-semibold cursor-pointer ${
                          jobTitle === preset.label
                            ? 'bg-[#132238] text-white border-[#132238]'
                            : 'bg-white text-[#132238] border-[#D8D3C8] hover:border-[#132238]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Pay Structure Checkboxes (Commission vs Fixed Salary vs Both) */}
              {roleMode !== 'ADMIN' && (
                <div className="p-3.5 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#132238]">
                      نظام الأجر والمحاسبة (حدد بالعلامة)
                    </span>
                    <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-white border border-[#E5E1D8] text-[#132238]">
                      {activePayBadgeText}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {/* Fixed Salary Checkbox & Input */}
                    <div
                      className={`p-3 rounded-lg border transition-colors ${
                        hasSalary ? 'bg-white border-[#132238]' : 'bg-white/60 border-[#E5E1D8]'
                      }`}
                    >
                      <label className="flex items-center gap-2.5 text-xs font-bold text-[#132238] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={hasSalary}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setHasSalary(checked);
                            if (!checked) setFixedSalary('0');
                          }}
                          className="w-4 h-4 accent-[#132238]"
                        />
                        <span>مرتب شهري ثابت (ج.م)</span>
                      </label>

                      {hasSalary ? (
                        <div className="mt-2.5">
                          <SmartNumberInput
                            min="1"
                            step="any"
                            required
                            restoreOnBlurIfEmpty={false}
                            value={fixedSalary === '0' ? '' : fixedSalary}
                            onValueChange={setFixedSalary}
                            placeholder="مثال: 3500"
                            className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num text-[#132238] focus:outline-none focus:border-[#132238]"
                          />
                        </div>
                      ) : (
                        <div className="mt-2 text-[11px] text-slate-400">غير مفعّل — علّم للتفعيل</div>
                      )}
                    </div>

                    {/* Commission Checkbox & Input */}
                    <div
                      className={`p-3 rounded-lg border transition-colors ${
                        hasCommission ? 'bg-white border-[#132238]' : 'bg-white/60 border-[#E5E1D8]'
                      }`}
                    >
                      <label className="flex items-center gap-2.5 text-xs font-bold text-[#132238] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={hasCommission}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setHasCommission(checked);
                            if (!checked) setCommissionRate('0');
                            else if (commissionRate === '0' || !commissionRate) setCommissionRate('5');
                          }}
                          className="w-4 h-4 accent-[#132238]"
                        />
                        <span>نسبة عمولة من المبيعات (%)</span>
                      </label>

                      {hasCommission ? (
                        <div className="mt-2.5">
                          <SmartNumberInput
                            min="0.1"
                            max="100"
                            step="0.1"
                            required
                            restoreOnBlurIfEmpty={false}
                            value={commissionRate === '0' ? '' : commissionRate}
                            onValueChange={setCommissionRate}
                            placeholder="مثال: 5"
                            className="w-full px-3 py-2 bg-[#FAF8F3] border border-[#D8D3C8] rounded-lg text-base sm:text-sm font-mono-num text-[#132238] focus:outline-none focus:border-[#132238]"
                          />
                        </div>
                      ) : (
                        <div className="mt-2 text-[11px] text-slate-400">غير مفعّلة — علّم للتفعيل</div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Permissions */}
              {roleMode !== 'ADMIN' && (
                <div className="pt-2 border-t border-[#E5E1D8] space-y-2">
                  <div className="text-xs font-bold text-[#132238]">تخصيص صلاحيات الحساب</div>
                  <div className="space-y-2">
                    {PERMISSION_LABELS.map((item) => (
                      <label key={item.key} className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={perms[item.key]}
                          onChange={(e) => setPerms((p) => ({ ...p, [item.key]: e.target.checked }))}
                          className="w-4 h-4 accent-[#132238]"
                        />
                        <span>{item.label}</span>
                      </label>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-500 pt-1">
                    ملاحظة: يمكنك إلغاء صلاحيات البيع عن الموظفين غير البائعين (مثل مختص النظافة)، بينما سعر الجملة وصافي الأرباح محجوبان تلقائياً.
                  </p>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 sticky bottom-0 bg-white py-2 border-t border-[#F0EDE6]">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2.5 border border-[#D8D3C8] rounded-lg text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2.5 bg-[#132238] text-white rounded-lg text-xs font-bold hover:bg-[#1C3150] disabled:opacity-50 cursor-pointer"
                >
                  {saving ? 'جاري الحفظ...' : 'حفظ الحساب'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Permanent User Delete Confirmation Modal */}
      {deleteConfirmUser && (
        <div className="fixed inset-0 bg-black/45 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] p-5 space-y-4 my-auto max-h-[90dvh] overflow-y-auto">
            <h3 className="text-base font-bold text-red-700">تأكيد الحذف النهائي للحساب</h3>
            <p className="text-sm text-slate-600">
              هل أنت متأكد من حذف حساب <strong>{deleteConfirmUser.name}</strong> ({deleteConfirmUser.username}) نهائياً؟
              سيتم مسح الحساب من قاعدة البيانات بشكل كامل ولا يمكن استرجاعه، مع بقاء سجل الفواتير السابقة محفوظاً.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmUser(null)}
                className="px-4 py-2 border border-[#D8D3C8] rounded-lg text-xs font-semibold text-slate-700 cursor-pointer"
              >
                تراجع
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => handlePermanentDelete(deleteConfirmUser)}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {deleting ? 'جاري الحذف...' : 'حذف الحساب نهائياً'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
