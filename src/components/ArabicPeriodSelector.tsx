import React from 'react';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import type { ReportPeriodMode } from '../types.ts';

export const ARABIC_MONTHS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '01', label: '01 - يناير' },
  { value: '02', label: '02 - فبراير' },
  { value: '03', label: '03 - مارس' },
  { value: '04', label: '04 - أبريل' },
  { value: '05', label: '05 - مايو' },
  { value: '06', label: '06 - يونيو' },
  { value: '07', label: '07 - يوليو' },
  { value: '08', label: '08 - أغسطس' },
  { value: '09', label: '09 - سبتمبر' },
  { value: '10', label: '10 - أكتوبر' },
  { value: '11', label: '11 - نوفمبر' },
  { value: '12', label: '12 - ديسمبر' },
];

export function getDaysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function getIsoDateOffset(baseIso: string, deltaDays: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y || new Date().getUTCFullYear(), (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export function getPreviousMonthSameDay(baseIso: string): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const probe = new Date(Date.UTC(y || new Date().getUTCFullYear(), (m || 1) - 2, 1));
  const lastDay = new Date(Date.UTC(probe.getUTCFullYear(), probe.getUTCMonth() + 1, 0)).getUTCDate();
  const clamped = Math.min(d || 1, lastDay);
  return new Date(Date.UTC(probe.getUTCFullYear(), probe.getUTCMonth(), clamped)).toISOString().slice(0, 10);
}

export function getLastMonthStr(todayIso: string): string {
  const [y, m] = todayIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y || new Date().getUTCFullYear(), (m || 1) - 2, 1));
  return dt.toISOString().slice(0, 7);
}

function buildYearList(focusYears: number[]): string[] {
  const currentY = new Date().getUTCFullYear();
  const minY = Math.min(currentY - 5, ...focusYears.filter((n) => Number.isFinite(n) && n > 2000));
  const maxY = Math.max(currentY + 1, ...focusYears.filter((n) => Number.isFinite(n) && n > 2000));
  const out: string[] = [];
  for (let y = maxY; y >= minY; y--) {
    out.push(String(y));
  }
  return out;
}

function parseIsoParts(iso: string, fallbackIso: string): { year: string; month: string; day: string } {
  const safe = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : fallbackIso;
  const [y, m, d] = safe.split('-');
  return { year: y, month: m, day: d };
}

function updateIsoPart(
  currentIso: string,
  fallbackIso: string,
  patch: Partial<{ year: string; month: string; day: string }>
): string {
  const cur = parseIsoParts(currentIso, fallbackIso);
  const y = patch.year ?? cur.year;
  const m = patch.month ?? cur.month;
  const maxDay = getDaysInMonth(Number(y), Number(m));
  const rawDay = Number(patch.day ?? cur.day);
  const clampedDay = String(Math.max(1, Math.min(maxDay, rawDay || 1))).padStart(2, '0');
  return `${y}-${m}-${clampedDay}`;
}

export interface ArabicPeriodValue {
  period: ReportPeriodMode;
  selectedDay: string;
  fromDate: string;
  toDate: string;
  selectedMonth: string;
  selectedYear: string;
}

interface ArabicPeriodSelectorProps {
  value: ArabicPeriodValue;
  onChange: (next: ArabicPeriodValue) => void;
  showShortcuts?: boolean;
  compact?: boolean;
}

export const ArabicPeriodSelector: React.FC<ArabicPeriodSelectorProps> = ({
  value,
  onChange,
  showShortcuts = true,
  compact = false,
}) => {
  const todayStr = new Date().toISOString().slice(0, 10);
  const currentMonthStr = todayStr.slice(0, 7);

  const dayParts = parseIsoParts(value.selectedDay, todayStr);
  const fromParts = parseIsoParts(value.fromDate, `${currentMonthStr}-01`);
  const toParts = parseIsoParts(value.toDate, todayStr);

  const monthSafe = /^\d{4}-\d{2}$/.test(value.selectedMonth) ? value.selectedMonth : currentMonthStr;
  const [mYear, mMonth] = monthSafe.split('-');
  const yearSafe = /^\d{4}$/.test(value.selectedYear) ? value.selectedYear : todayStr.slice(0, 4);

  const yearOptions = buildYearList([
    Number(dayParts.year),
    Number(mYear),
    Number(yearSafe),
    Number(fromParts.year),
    Number(toParts.year),
  ]);

  const maxDayCount = getDaysInMonth(Number(dayParts.year), Number(dayParts.month));
  const dayNumbers = Array.from({ length: maxDayCount }, (_, i) => String(i + 1).padStart(2, '0'));

  const fromDayCount = getDaysInMonth(Number(fromParts.year), Number(fromParts.month));
  const fromDays = Array.from({ length: fromDayCount }, (_, i) => String(i + 1).padStart(2, '0'));

  const toDayCount = getDaysInMonth(Number(toParts.year), Number(toParts.month));
  const toDays = Array.from({ length: toDayCount }, (_, i) => String(i + 1).padStart(2, '0'));

  const patchValue = (patch: Partial<ArabicPeriodValue>) => {
    onChange({ ...value, ...patch });
  };

  return (
    <div className="space-y-3">
      {/* Period Type Tabs: يوم | شهر | سنة | فترة من - إلى | الكلي */}
      <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5 p-1.5 bg-[#FAF8F3] border border-[#E5E1D8] rounded-xl">
        {(
          [
            { id: 'today', label: 'يوم' },
            { id: 'month', label: 'شهر' },
            { id: 'year', label: 'سنة' },
            { id: 'range', label: 'من - إلى' },
            { id: 'total', label: 'الكلي' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => patchValue({ period: tab.id })}
            className={`px-3 py-2 text-xs font-bold rounded-lg transition-colors cursor-pointer text-center whitespace-nowrap ${
              value.period === tab.id
                ? 'bg-[#132238] text-white shadow-xs'
                : 'text-slate-700 hover:bg-white hover:text-[#132238]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Cascading Context-Sensitive Arabic Date Selectors */}
      {value.period === 'today' && (
        <div className="bg-[#FAF8F3] border border-[#E5E1D8] rounded-xl p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#132238] flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-[#C89B3C]" />
              حدد اليوم والشهر والسنة:
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  patchValue({ selectedDay: getIsoDateOffset(value.selectedDay || todayStr, -1) })
                }
                className="p-1.5 bg-white border border-[#D8D3C8] hover:border-[#132238] rounded-lg text-[#132238] cursor-pointer"
                title="اليوم السابق"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() =>
                  patchValue({ selectedDay: getIsoDateOffset(value.selectedDay || todayStr, 1) })
                }
                className="p-1.5 bg-white border border-[#D8D3C8] hover:border-[#132238] rounded-lg text-[#132238] cursor-pointer"
                title="اليوم التالي"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">اليوم</label>
              <select
                value={dayParts.day}
                onChange={(e) =>
                  patchValue({
                    selectedDay: updateIsoPart(value.selectedDay, todayStr, { day: e.target.value }),
                  })
                }
                className="w-full px-2.5 py-2 bg-white border border-[#D8D3C8] rounded-lg text-xs sm:text-sm font-bold font-mono-num text-[#132238] focus:outline-none focus:border-[#132238]"
              >
                {dayNumbers.map((d) => (
                  <option key={d} value={d}>
                    يوم {Number(d)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">الشهر</label>
              <select
                value={dayParts.month}
                onChange={(e) =>
                  patchValue({
                    selectedDay: updateIsoPart(value.selectedDay, todayStr, { month: e.target.value }),
                  })
                }
                className="w-full px-2.5 py-2 bg-white border border-[#D8D3C8] rounded-lg text-xs sm:text-sm font-bold text-[#132238] focus:outline-none focus:border-[#132238]"
              >
                {ARABIC_MONTHS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">السنة</label>
              <select
                value={dayParts.year}
                onChange={(e) =>
                  patchValue({
                    selectedDay: updateIsoPart(value.selectedDay, todayStr, { year: e.target.value }),
                  })
                }
                className="w-full px-2.5 py-2 bg-white border border-[#D8D3C8] rounded-lg text-xs sm:text-sm font-bold font-mono-num text-[#132238] focus:outline-none focus:border-[#132238]"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      {value.period === 'month' && (
        <div className="bg-[#FAF8F3] border border-[#E5E1D8] rounded-xl p-3 space-y-2">
          <div className="text-xs font-bold text-[#132238] flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-[#C89B3C]" />
            حدد الشهر والسنة المطلوبين:
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">اختر الشهر</label>
              <select
                value={mMonth}
                onChange={(e) => patchValue({ selectedMonth: `${mYear}-${e.target.value}` })}
                className="w-full px-3 py-2 bg-white border border-[#D8D3C8] rounded-lg text-xs sm:text-sm font-bold text-[#132238] focus:outline-none focus:border-[#132238]"
              >
                {ARABIC_MONTHS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">اختر السنة</label>
              <select
                value={mYear}
                onChange={(e) => patchValue({ selectedMonth: `${e.target.value}-${mMonth}` })}
                className="w-full px-3 py-2 bg-white border border-[#D8D3C8] rounded-lg text-xs sm:text-sm font-bold font-mono-num text-[#132238] focus:outline-none focus:border-[#132238]"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    سنة {y}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      {value.period === 'year' && (
        <div className="bg-[#FAF8F3] border border-[#E5E1D8] rounded-xl p-3 space-y-2">
          <label className="text-xs font-bold text-[#132238] flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-[#C89B3C]" />
            اختر السنة المطلوبة:
          </label>
          <select
            value={yearSafe}
            onChange={(e) => patchValue({ selectedYear: e.target.value })}
            className="w-full sm:w-64 px-3 py-2 bg-white border border-[#D8D3C8] rounded-lg text-xs sm:text-sm font-bold font-mono-num text-[#132238] focus:outline-none focus:border-[#132238]"
          >
            {yearOptions.map((y) => (
              <option key={y} value={y}>
                سنة {y} بالكامل
              </option>
            ))}
          </select>
        </div>
      )}

      {value.period === 'range' && (
        <div className="bg-[#FAF8F3] border border-[#E5E1D8] rounded-xl p-3 grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <span className="block text-xs font-bold text-[#132238]">من تاريخ:</span>
            <div className="grid grid-cols-3 gap-1.5">
              <select
                value={fromParts.day}
                onChange={(e) =>
                  patchValue({
                    fromDate: updateIsoPart(value.fromDate, `${currentMonthStr}-01`, { day: e.target.value }),
                  })
                }
                className="px-2 py-2 bg-white border border-[#D8D3C8] rounded-lg text-xs font-bold font-mono-num text-[#132238] focus:outline-none"
              >
                {fromDays.map((d) => (
                  <option key={d} value={d}>
                    {Number(d)}
                  </option>
                ))}
              </select>
              <select
                value={fromParts.month}
                onChange={(e) =>
                  patchValue({
                    fromDate: updateIsoPart(value.fromDate, `${currentMonthStr}-01`, { month: e.target.value }),
                  })
                }
                className="px-2 py-2 bg-white border border-[#D8D3C8] rounded-lg text-xs font-bold text-[#132238] focus:outline-none"
              >
                {ARABIC_MONTHS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
              <select
                value={fromParts.year}
                onChange={(e) =>
                  patchValue({
                    fromDate: updateIsoPart(value.fromDate, `${currentMonthStr}-01`, { year: e.target.value }),
                  })
                }
                className="px-2 py-2 bg-white border border-[#D8D3C8] rounded-lg text-xs font-bold font-mono-num text-[#132238] focus:outline-none"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-bold text-[#132238]">إلى تاريخ:</span>
            <div className="grid grid-cols-3 gap-1.5">
              <select
                value={toParts.day}
                onChange={(e) =>
                  patchValue({
                    toDate: updateIsoPart(value.toDate, todayStr, { day: e.target.value }),
                  })
                }
                className="px-2 py-2 bg-white border border-[#D8D3C8] rounded-lg text-xs font-bold font-mono-num text-[#132238] focus:outline-none"
              >
                {toDays.map((d) => (
                  <option key={d} value={d}>
                    {Number(d)}
                  </option>
                ))}
              </select>
              <select
                value={toParts.month}
                onChange={(e) =>
                  patchValue({
                    toDate: updateIsoPart(value.toDate, todayStr, { month: e.target.value }),
                  })
                }
                className="px-2 py-2 bg-white border border-[#D8D3C8] rounded-lg text-xs font-bold text-[#132238] focus:outline-none"
              >
                {ARABIC_MONTHS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
              <select
                value={toParts.year}
                onChange={(e) =>
                  patchValue({
                    toDate: updateIsoPart(value.toDate, todayStr, { year: e.target.value }),
                  })
                }
                className="px-2 py-2 bg-white border border-[#D8D3C8] rounded-lg text-xs font-bold font-mono-num text-[#132238] focus:outline-none"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      {value.period === 'total' && (
        <div className="flex items-center gap-2 text-xs text-slate-700 bg-[#FAF8F3] border border-[#E5E1D8] rounded-xl px-3.5 py-2.5 font-medium">
          <Calendar className="w-4 h-4 text-[#C89B3C] shrink-0" />
          <span>عرض كشف شامل ومُجمّع لجميع العمليات والفواتير منذ بداية التشغيل.</span>
        </div>
      )}

      {/* Quick Date Shortcuts */}
      {showShortcuts && (
        <div className={`flex flex-wrap items-center gap-1.5 ${compact ? 'text-[11px]' : 'text-xs'}`}>
          <span className="text-slate-500 font-semibold ml-1">اختصار سريع:</span>
          <button
            type="button"
            onClick={() => patchValue({ period: 'today', selectedDay: todayStr })}
            className="px-2.5 py-1 bg-[#FAF8F3] border border-[#D8D3C8] hover:border-[#132238] rounded-md font-semibold text-[#132238] cursor-pointer"
          >
            اليوم
          </button>
          <button
            type="button"
            onClick={() => patchValue({ period: 'today', selectedDay: getIsoDateOffset(todayStr, -1) })}
            className="px-2.5 py-1 bg-[#FAF8F3] border border-[#D8D3C8] hover:border-[#132238] rounded-md font-semibold text-[#132238] cursor-pointer"
          >
            أمس
          </button>
          <button
            type="button"
            onClick={() =>
              patchValue({
                period: 'today',
                selectedDay: getPreviousMonthSameDay(value.selectedDay || todayStr),
              })
            }
            className="px-2.5 py-1 bg-[#FAF8F3] border border-[#D8D3C8] hover:border-[#132238] rounded-md font-semibold text-[#132238] cursor-pointer"
          >
            نفس اليوم الشهر الماضي
          </button>
          <button
            type="button"
            onClick={() => patchValue({ period: 'month', selectedMonth: currentMonthStr })}
            className="px-2.5 py-1 bg-[#FAF8F3] border border-[#D8D3C8] hover:border-[#132238] rounded-md font-semibold text-[#132238] cursor-pointer"
          >
            الشهر الحالي
          </button>
          <button
            type="button"
            onClick={() => patchValue({ period: 'month', selectedMonth: getLastMonthStr(todayStr) })}
            className="px-2.5 py-1 bg-[#FAF8F3] border border-[#D8D3C8] hover:border-[#132238] rounded-md font-semibold text-[#132238] cursor-pointer"
          >
            الشهر الماضي
          </button>
          <button
            type="button"
            onClick={() =>
              patchValue({
                period: 'range',
                fromDate: `${currentMonthStr}-01`,
                toDate: todayStr,
              })
            }
            className="px-2.5 py-1 bg-[#FAF8F3] border border-[#D8D3C8] hover:border-[#132238] rounded-md font-semibold text-[#132238] cursor-pointer"
          >
            من بداية الشهر ← اليوم
          </button>
        </div>
      )}
    </div>
  );
};
