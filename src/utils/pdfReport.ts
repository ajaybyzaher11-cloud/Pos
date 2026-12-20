import { jsPDF } from 'jspdf';
import { formatDateTime, formatMoney, formatTimeOnly } from '../api.ts';
import type {
  BazaarExpense,
  SellerPayoutSummary,
  SuperAdminCurrencyBreakdown,
  SuperAdminInvoiceCommission,
  SuperAdminProfitSummary,
} from '../types.ts';
import { getActiveBazaarName, getActiveInvoiceColors, getBrandFileSlug } from './branding.ts';

interface ComputedRow extends SuperAdminCurrencyBreakdown {
  effective_rate: number | null;
  effective_sales_egp: number | null;
  effective_comm_egp: number | null;
  effective_profit_before_damage_egp: number | null;
}

export function computeLiveSummary(
  summary: SuperAdminProfitSummary,
  draftRates: Record<string, string>
) {
  let totalSalesEgp = 0;
  let coveredWholesaleCostEgp = 0;
  let totalCommissionsEgp = 0;
  const missingCurrencies: string[] = [];
  const effectiveRateMap = new Map<string, number>();

  const currencies: ComputedRow[] = summary.currencies.map((c) => {
    const isEgp = c.currency_name === 'جنيه مصري';
    let effectiveRate: number | null = isEgp ? 1 : c.exchange_rate_to_egp;

    if (!isEgp && draftRates[c.currency_name] !== undefined) {
      const parsed = Number(draftRates[c.currency_name]);
      effectiveRate = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }

    const hasRate = effectiveRate !== null && effectiveRate > 0;
    if (hasRate) {
      effectiveRateMap.set(c.currency_name, effectiveRate!);
    }

    const salesEgp = hasRate ? Number((c.net_sales * effectiveRate!).toFixed(2)) : null;
    const commEgp = hasRate ? Number((c.commission_amount * effectiveRate!).toFixed(2)) : null;
    const profitBeforeDmg =
      salesEgp !== null ? Number((salesEgp - c.wholesale_cost_egp).toFixed(2)) : null;

    if (salesEgp !== null) {
      totalSalesEgp += salesEgp;
      coveredWholesaleCostEgp += c.wholesale_cost_egp;
      totalCommissionsEgp += commEgp ?? 0;
    } else if (c.net_sales > 0) {
      missingCurrencies.push(c.currency_name);
    }

    return {
      ...c,
      effective_rate: effectiveRate,
      effective_sales_egp: salesEgp,
      effective_comm_egp: commEgp,
      effective_profit_before_damage_egp: profitBeforeDmg,
    };
  });

  const invoiceCommissions: SuperAdminInvoiceCommission[] = (summary.invoice_commissions ?? []).map((ic) => {
    const isEgp = ic.currency_name === 'جنيه مصري';
    let rate: number | null = isEgp ? 1 : (effectiveRateMap.get(ic.currency_name) ?? null);
    if (!isEgp && rate === null && draftRates[ic.currency_name] !== undefined) {
      const parsed = Number(draftRates[ic.currency_name]);
      rate = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }
    const commEgp = rate !== null && rate > 0 ? Number((ic.commission_amount * rate).toFixed(2)) : null;
    return {
      ...ic,
      commission_egp: commEgp,
    };
  });

  const commBySeller = new Map<number, { commEgp: number; hasMissing: boolean }>();
  for (const ic of invoiceCommissions) {
    if (!ic.seller_id) continue;
    const cur = commBySeller.get(ic.seller_id) ?? { commEgp: 0, hasMissing: false };
    if (ic.commission_egp !== null) {
      cur.commEgp += ic.commission_egp;
    } else if (ic.net_sales > 0 && ic.commission_rate > 0) {
      cur.hasMissing = true;
    }
    commBySeller.set(ic.seller_id, cur);
  }

  const sellerPayouts: SellerPayoutSummary[] = (summary.seller_payouts ?? []).map((sp) => {
    const liveComm = commBySeller.get(sp.seller_id);
    const commEgp = liveComm
      ? liveComm.hasMissing
        ? null
        : Number(liveComm.commEgp.toFixed(2))
      : sp.commission_egp;
    const salaryApplied = Number((sp.salary_applied_egp ?? 0).toFixed(2));
    return {
      ...sp,
      commission_egp: commEgp,
      total_due_egp: commEgp !== null ? Number((salaryApplied + commEgp).toFixed(2)) : null,
    };
  });

  const totalSalariesEgp = Number((summary.totals.total_salaries_egp ?? 0).toFixed(2));
  const totalExpensesEgp = Number((summary.totals.total_expenses_egp ?? 0).toFixed(2));
  const totalSupplierPaidEgp = Number(
    (summary.totals.total_supplier_paid_egp ?? summary.supplier_purchases_totals?.total_paid_egp ?? 0).toFixed(2)
  );
  const grossProfitBeforeDamageEgp = Number((totalSalesEgp - coveredWholesaleCostEgp).toFixed(2));
  const profitAfterDamageEgp = Number(
    (grossProfitBeforeDamageEgp - summary.totals.total_damage_cost_egp).toFixed(2)
  );
  const finalNetProfitEgp = Number(
    (
      profitAfterDamageEgp -
      totalCommissionsEgp -
      totalSalariesEgp -
      totalExpensesEgp -
      totalSupplierPaidEgp
    ).toFixed(2)
  );

  return {
    currencies,
    invoiceCommissions,
    sellerPayouts,
    missingCurrencies,
    totals: {
      ...summary.totals,
      total_sales_egp: Number(totalSalesEgp.toFixed(2)),
      covered_wholesale_cost_egp: Number(coveredWholesaleCostEgp.toFixed(2)),
      gross_profit_before_damage_egp: grossProfitBeforeDamageEgp,
      profit_after_damage_egp: profitAfterDamageEgp,
      total_commissions_egp: Number(totalCommissionsEgp.toFixed(2)),
      total_salaries_egp: totalSalariesEgp,
      total_expenses_egp: totalExpensesEgp,
      total_supplier_paid_egp: totalSupplierPaidEgp,
      final_net_profit_egp: finalNetProfitEgp,
    },
  };
}

export async function downloadSuperAdminPdfReport(options: {
  summary: SuperAdminProfitSummary;
  draftRates: Record<string, string>;
  ownerName: string;
  sellerFilterName?: string;
  bazaarName?: string | null;
  invoiceSortOrder?: 'asc' | 'desc';
}) {
  const { summary, draftRates, ownerName, sellerFilterName, bazaarName: bazaarNameOverride, invoiceSortOrder = 'asc' } = options;
  if (typeof document !== 'undefined' && 'fonts' in document) {
    await document.fonts.ready;
  }

  const colors = getActiveInvoiceColors();
  const live = computeLiveSummary(summary, draftRates);
  const sortedInvoiceCommissions = [...live.invoiceCommissions].sort((a, b) =>
    invoiceSortOrder === 'asc'
      ? a.invoice_number - b.invoice_number
      : b.invoice_number - a.invoice_number
  );
  const sortedInvoices = [...summary.invoices].sort((a, b) =>
    invoiceSortOrder === 'asc'
      ? a.invoice_number - b.invoice_number
      : b.invoice_number - a.invoice_number
  );

  const PAGE_W = 1240;
  const PAGE_H = 1754;
  const MARGIN = 60;
  const CONTENT_W = PAGE_W - MARGIN * 2;
  const BOTTOM_LIMIT = PAGE_H - 95;

  const pages: HTMLCanvasElement[] = [];

  const createPage = () => {
    const canvas = document.createElement('canvas');
    canvas.width = PAGE_W;
    canvas.height = PAGE_H;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    ctx.direction = 'rtl';
    ctx.textBaseline = 'middle';
    pages.push(canvas);
    return ctx;
  };

  let ctx = createPage();
  let y = MARGIN;

  const ensureSpace = (neededHeight: number) => {
    if (y + neededHeight > BOTTOM_LIMIT) {
      ctx = createPage();
      y = MARGIN;
    }
  };

  const drawText = (
    text: string,
    x: number,
    yPos: number,
    opts: {
      size?: number;
      weight?: string;
      color?: string;
      align?: CanvasTextAlign;
      maxWidth?: number;
    } = {}
  ) => {
    const {
      size = 20,
      weight = '500',
      color = '#132238',
      align = 'right',
      maxWidth,
    } = opts;
    ctx.save();
    ctx.font = `${weight} ${size}px "Cairo", "IBM Plex Sans Arabic", sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.direction = 'rtl';
    if (maxWidth) {
      ctx.fillText(text, x, yPos, maxWidth);
    } else {
      ctx.fillText(text, x, yPos);
    }
    ctx.restore();
  };

  const drawRect = (x: number, yPos: number, w: number, h: number, fill: string, stroke?: string) => {
    ctx.save();
    ctx.fillStyle = fill;
    ctx.fillRect(x, yPos, w, h);
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x, yPos, w, h);
    }
    ctx.restore();
  };

  const drawSectionHeader = (title: string) => {
    ensureSpace(70);
    drawRect(MARGIN, y, CONTENT_W, 44, colors.primary);
    drawText(title, PAGE_W - MARGIN - 16, y + 22, {
      size: 20,
      weight: '700',
      color: colors.onPrimary,
    });
    y += 54;
  };

  const reportTypeLabel = summary.report_type_label || 'تقرير مالي';
  const periodValue = summary.period_value || summary.scope_label;

  const bazaarName = getActiveBazaarName(bazaarNameOverride);
  // --- Header Banner (التقرير المالي + نوع الفترة المختارة + اسم البائع إن وُجد) ---
  drawRect(MARGIN, y, CONTENT_W, 128, colors.primary);
  drawRect(MARGIN, y + 122, CONTENT_W, 6, colors.accent);
  drawText(`${bazaarName} — التقرير المالي`, PAGE_W - MARGIN - 24, y + 36, {
    size: 30,
    weight: '700',
    color: colors.onPrimary,
    maxWidth: CONTENT_W - 48,
  });
  drawText(
    `نوع التقرير: ${reportTypeLabel} (${periodValue})${sellerFilterName ? `  ·  البائع: ${sellerFilterName}` : ''}`,
    PAGE_W - MARGIN - 24,
    y + 74,
    {
      size: 19,
      weight: '700',
      color: colors.accentLight,
    }
  );
  drawText(
    `المسؤول: ${ownerName}  ·  تاريخ الطباعة: ${formatDateTime(new Date().toISOString())}`,
    PAGE_W - MARGIN - 24,
    y + 104,
    {
      size: 16,
      weight: '500',
      color: colors.onPrimary,
    }
  );
  y += 150;

  // --- Pieces & Orders KPI Row ---
  ensureSpace(120);
  const kpiCards = [
    { label: 'إجمالي القطع المباعة (الصافية)', value: `${live.totals.total_pieces_sold} قطعة`, color: '#132238' },
    { label: 'القطع المرتجعة المعتمدة', value: `${live.totals.total_pieces_returned} قطعة`, color: '#B45309' },
    { label: 'القطع الهالكة / التالفة', value: `${live.totals.total_damaged_pieces} قطعة`, color: '#B91C1C' },
    { label: 'عدد الفواتير النشطة', value: `${live.totals.total_active_invoices} فاتورة`, color: '#132238' },
  ];
  const cardGap = 16;
  const cardW = (CONTENT_W - cardGap * 3) / 4;
  kpiCards.forEach((k, idx) => {
    const cx = PAGE_W - MARGIN - cardW - idx * (cardW + cardGap);
    drawRect(cx, y, cardW, 92, colors.softBg, '#E5E1D8');
    drawText(k.label, cx + cardW - 14, y + 28, { size: 15, weight: '600', color: '#475569' });
    drawText(k.value, cx + cardW - 14, y + 64, { size: 24, weight: '700', color: k.color });
  });
  y += 116;

  // --- Section 1: Currency Conversion Breakdown (Req 6: Only sold currencies appear, never forced EGP first) ---
  drawSectionHeader('أولاً: تفصيل المبيعات حسب عملة البيع وسعر الصرف');

  const activeCurrencies = live.currencies.filter(
    (c) => c.net_sales > 0 || c.pieces_sold > 0 || c.pieces_returned > 0
  );

  if (activeCurrencies.length === 0) {
    ensureSpace(50);
    drawRect(MARGIN, y, CONTENT_W, 42, '#FAF8F3', '#E5E1D8');
    drawText('لا توجد مبيعات مسجلة في هذه الفترة.', PAGE_W - MARGIN - 16, y + 21, {
      size: 16,
      weight: '500',
      color: '#64748B',
    });
    y += 58;
  } else {
    const curCols = [
      { label: 'العملة', w: 180 },
      { label: 'القطع', w: 120 },
      { label: 'صافي المبيعات', w: 200 },
      { label: 'سعر الصرف', w: 170 },
      { label: 'المبيعات بالجنيه (ج.م)', w: 220 },
      { label: 'تكلفة الجملة (ج.م)', w: 230 },
    ];

    const drawCurHeader = () => {
      ensureSpace(46);
      drawRect(MARGIN, y, CONTENT_W, 42, '#F1EFE9', '#D8D3C8');
      let rx = PAGE_W - MARGIN;
      for (const col of curCols) {
        drawText(col.label, rx - 12, y + 21, { size: 16, weight: '700', color: '#132238' });
        rx -= col.w;
      }
      y += 42;
    };
    drawCurHeader();

    for (const c of activeCurrencies) {
      ensureSpace(46);
      drawRect(MARGIN, y, CONTENT_W, 42, '#FFFFFF', '#E5E1D8');
      let rx = PAGE_W - MARGIN;
      const rateLabel =
        c.currency_name === 'جنيه مصري'
          ? 'العملة المحلية'
          : c.effective_rate
            ? `${c.effective_rate} ج.م`
            : 'لم يُحدد';
      const convertedLabel =
        c.effective_sales_egp !== null ? formatMoney(c.effective_sales_egp, 'ج.م') : 'بانتظار الصرف';

      const cells = [
        c.currency_name, // Currency name ONLY (no numbers)
        `${c.pieces_sold} قطعة`,
        formatMoney(c.net_sales, c.currency_symbol),
        rateLabel,
        convertedLabel,
        formatMoney(c.wholesale_cost_egp, 'ج.م'),
      ];
      cells.forEach((val, idx) => {
        drawText(val, rx - 12, y + 21, {
          size: 16,
          weight: idx === 0 || idx === 4 ? '700' : '500',
          color: idx === 4 && c.effective_sales_egp === null ? '#B45309' : '#132238',
          maxWidth: curCols[idx].w - 20,
        });
        rx -= curCols[idx].w;
      });
      y += 42;
    }
    y += 22;
  }

  // --- Section 2: Profit Waterfall (Req 1, 2, 3 & Expenses) ---
  drawSectionHeader('ثانياً: دورة المكسب النهائي بالجنيه المصري (ج.م)');

  const waterfallRows: Array<{ label: string; value: string; color: string; bold?: boolean; bg: string }> = [
    {
      label: '(+) إجمالي المبيعات بالجنيه (ج.م)',
      value: formatMoney(live.totals.total_sales_egp, 'ج.م'),
      color: '#132238',
      bg: '#FFFFFF',
    },
    {
      label: '(-) تكلفة البضاعة المباعة بسعر الجملة (ج.م)',
      value: `- ${formatMoney(live.totals.covered_wholesale_cost_egp, 'ج.م')}`,
      color: '#B45309',
      bg: '#FAF8F3',
    },
    {
      label: '(=) مجمل ربح المبيعات قبل خصم الهالك والعمولات والرواتب والمصاريف',
      value: formatMoney(live.totals.gross_profit_before_damage_egp, 'ج.م'),
      color: '#132238',
      bold: true,
      bg: '#FFFFFF',
    },
    {
      label: `(-) إجمالي تكلفة الهالك والتالف بسعر الجملة (${live.totals.total_damaged_pieces} قطعة)`,
      value: `- ${formatMoney(live.totals.total_damage_cost_egp, 'ج.م')}`,
      color: '#B91C1C',
      bg: '#FEF2F2',
    },
    {
      label: '(-) عمولات البائعين بالجنيه (ج.م)',
      value: `- ${formatMoney(live.totals.total_commissions_egp, 'ج.م')}`,
      color: '#B45309',
      bg: '#FAF8F3',
    },
    ...(summary.period === 'month' || live.totals.total_salaries_egp > 0
      ? [
          {
            label: '(-) رواتب البائعين الثابتة الشهرية (ج.م)',
            value: `- ${formatMoney(live.totals.total_salaries_egp, 'ج.م')}`,
            color: '#B45309',
            bg: '#FFFFFF',
          },
        ]
      : []),
    {
      label: `(-) مصاريف وفواتير المحل التشغيلية (${(summary.expenses ?? []).length} بند)`,
      value: `- ${formatMoney(live.totals.total_expenses_egp, 'ج.م')}`,
      color: '#B91C1C',
      bg: '#FEF2F2',
    },
    {
      label: `(-) مشتريات البضائع المسددة للموردين والتجار (${summary.supplier_purchases_totals?.orders_count ?? 0} توريد)`,
      value: `- ${formatMoney(live.totals.total_supplier_paid_egp, 'ج.م')}`,
      color: '#B91C1C',
      bg: '#FAF8F3',
    },
    {
      label: '(=) صافي المكسب النهائي بالجنيه المصري (ج.م)',
      value: formatMoney(live.totals.final_net_profit_egp, 'ج.م'),
      color: live.totals.final_net_profit_egp >= 0 ? '#047857' : '#B91C1C',
      bold: true,
      bg: '#ECFDF5',
    },
  ];

  for (const row of waterfallRows) {
    ensureSpace(48);
    drawRect(MARGIN, y, CONTENT_W, 44, row.bg, '#D8D3C8');
    drawText(row.label, PAGE_W - MARGIN - 16, y + 22, {
      size: row.bold ? 18 : 16,
      weight: row.bold ? '700' : '500',
      color: '#132238',
    });
    drawText(row.value, MARGIN + 16, y + 22, {
      size: row.bold ? 20 : 17,
      weight: '700',
      color: row.color,
      align: 'left',
    });
    y += 44;
  }

  if (live.missingCurrencies.length > 0) {
    ensureSpace(44);
    y += 8;
    drawText(
      `تنبيه: لم يتم إدخال سعر الصرف للعملات التالية: ${live.missingCurrencies.join('، ')} — ولم تدخل مبيعاتها ضمن الإجمالي بالجنيه.`,
      PAGE_W - MARGIN,
      y + 16,
      { size: 15, weight: '700', color: '#B45309' }
    );
    y += 32;
  }
  y += 22;

  // --- Section 3: Seller Payouts & Commission Per Invoice ---
  if (live.sellerPayouts.length > 0 || sortedInvoiceCommissions.length > 0) {
    drawSectionHeader('ثالثاً: مستحقات وعمولات البائعين (الراتب الثابت + العمولة بالجنيه)');

    if (live.sellerPayouts.length > 0) {
      const payoutCols = [
        { label: 'اسم البائع', w: 250 },
        { label: 'الراتب الشهري الثابت', w: 200 },
        { label: 'نسبة العمولة', w: 130 },
        { label: 'العمولة بالجنيه (ج.م)', w: 220 },
        { label: 'إجمالي المستحق (ج.م)', w: 320 },
      ];
      const drawPayoutHeader = () => {
        ensureSpace(44);
        drawRect(MARGIN, y, CONTENT_W, 40, '#F1EFE9', '#D8D3C8');
        let rx = PAGE_W - MARGIN;
        for (const col of payoutCols) {
          drawText(col.label, rx - 10, y + 20, { size: 15, weight: '700', color: '#132238' });
          rx -= col.w;
        }
        y += 40;
      };
      drawPayoutHeader();

      for (const sp of live.sellerPayouts) {
        if (y + 40 > BOTTOM_LIMIT) {
          ctx = createPage();
          y = MARGIN;
          drawPayoutHeader();
        }
        drawRect(MARGIN, y, CONTENT_W, 38, '#FFFFFF', '#E5E1D8');
        let rx = PAGE_W - MARGIN;
        const salaryTxt =
          sp.fixed_salary > 0
            ? summary.period === 'month'
              ? formatMoney(sp.fixed_salary, 'ج.م')
              : `${formatMoney(sp.fixed_salary, 'ج.م')} (شهري)`
            : '—';
        const commTxt = sp.commission_egp !== null ? formatMoney(sp.commission_egp, 'ج.م') : 'بانتظار الصرف';
        const totalTxt =
          sp.total_due_egp !== null ? formatMoney(sp.total_due_egp, 'ج.م') : 'بانتظار الصرف';
        const cells = [sp.seller_name, salaryTxt, `${sp.commission_rate}%`, commTxt, totalTxt];
        cells.forEach((val, idx) => {
          drawText(val, rx - 10, y + 19, {
            size: 14,
            weight: idx === 0 || idx === 4 ? '700' : '500',
            color: idx === 4 ? (sp.total_due_egp !== null ? '#047857' : '#B45309') : '#132238',
            maxWidth: payoutCols[idx].w - 16,
          });
          rx -= payoutCols[idx].w;
        });
        y += 38;
      }
      y += 16;
    }

    if (sortedInvoiceCommissions.length > 0) {
      const commCols = [
        { label: 'رقم الفاتورة', w: 120 },
        { label: 'اسم البائع', w: 210 },
        { label: 'النسبة', w: 90 },
        { label: 'العملة', w: 140 },
        { label: 'صافي الفاتورة', w: 180 },
        { label: 'العمولة بالعملة', w: 180 },
        { label: 'العمولة بالجنيه (ج.م)', w: 200 },
      ];
      const drawCommHeader = () => {
        ensureSpace(44);
        drawRect(MARGIN, y, CONTENT_W, 40, '#F1EFE9', '#D8D3C8');
        let rx = PAGE_W - MARGIN;
        for (const col of commCols) {
          drawText(col.label, rx - 10, y + 20, { size: 15, weight: '700', color: '#132238' });
          rx -= col.w;
        }
        y += 40;
      };
      drawCommHeader();

      for (const ic of sortedInvoiceCommissions) {
        if (y + 40 > BOTTOM_LIMIT) {
          ctx = createPage();
          y = MARGIN;
          drawCommHeader();
        }
        drawRect(MARGIN, y, CONTENT_W, 38, '#FFFFFF', '#E5E1D8');
        let rx = PAGE_W - MARGIN;
        const commEgpLabel =
          ic.commission_egp !== null ? formatMoney(ic.commission_egp, 'ج.م') : 'بانتظار الصرف';
        const cells = [
          `#${ic.invoice_number}`,
          ic.seller_name,
          `${ic.commission_rate}%`,
          ic.currency_name,
          formatMoney(ic.net_sales, ic.currency_symbol),
          formatMoney(ic.commission_amount, ic.currency_symbol),
          commEgpLabel,
        ];
        cells.forEach((val, idx) => {
          drawText(val, rx - 10, y + 19, {
            size: 14,
            weight: idx === 0 || idx === 6 ? '700' : '500',
            color: idx === 6 ? (ic.commission_egp !== null ? '#047857' : '#B45309') : '#132238',
            maxWidth: commCols[idx].w - 16,
          });
          rx -= commCols[idx].w;
        });
        y += 38;
      }
      y += 24;
    }
  }

  // --- Section 4: Grouped Bazaar Operating Expenses ---
  if ((summary.expenses ?? []).length > 0) {
    drawSectionHeader('رابعاً: مصاريف وفواتير المحل التشغيلية (مُجمّعة حسب المسمى)');
    const expCols = [
      { label: 'البند / البيان', w: 300 },
      { label: 'التصنيف', w: 180 },
      { label: 'التاريخ', w: 150 },
      { label: 'المبلغ (ج.م)', w: 180 },
      { label: 'ملاحظات', w: 310 },
    ];
    const drawExpHeader = () => {
      ensureSpace(44);
      drawRect(MARGIN, y, CONTENT_W, 40, '#F1EFE9', '#D8D3C8');
      let rx = PAGE_W - MARGIN;
      for (const col of expCols) {
        drawText(col.label, rx - 10, y + 20, { size: 15, weight: '700', color: '#132238' });
        rx -= col.w;
      }
      y += 40;
    };

    const groupedExpenses = new Map<string, BazaarExpense[]>();
    for (const ex of summary.expenses) {
      const gTitle = ex.group_title?.trim() || 'مصروفات عامة';
      const arr = groupedExpenses.get(gTitle) ?? [];
      arr.push(ex);
      groupedExpenses.set(gTitle, arr);
    }

    drawExpHeader();

    for (const [groupTitle, items] of groupedExpenses.entries()) {
      const groupTotal = items.reduce((sum, item) => sum + Number(item.amount_egp || 0), 0);
      if (y + 42 > BOTTOM_LIMIT) {
        ctx = createPage();
        y = MARGIN;
        drawExpHeader();
      }
      drawRect(MARGIN, y, CONTENT_W, 38, colors.softBg, colors.accent);
      drawText(`المسمى: ${groupTitle} (${items.length} بند)`, PAGE_W - MARGIN - 14, y + 19, {
        size: 15,
        weight: '700',
        color: '#132238',
      });
      drawText(`إجمالي المجموعة: ${formatMoney(groupTotal, 'ج.م')}`, MARGIN + 14, y + 19, {
        size: 15,
        weight: '700',
        color: '#B91C1C',
        align: 'left',
      });
      y += 38;

      for (const ex of items) {
        if (y + 40 > BOTTOM_LIMIT) {
          ctx = createPage();
          y = MARGIN;
          drawExpHeader();
        }
        drawRect(MARGIN, y, CONTENT_W, 38, '#FFFFFF', '#E5E1D8');
        let rx = PAGE_W - MARGIN;
        const cells = [
          ex.title,
          ex.category,
          ex.expense_date,
          formatMoney(ex.amount_egp, 'ج.م'),
          ex.notes || '—',
        ];
        cells.forEach((val, idx) => {
          drawText(val, rx - 10, y + 19, {
            size: 14,
            weight: idx === 0 || idx === 3 ? '700' : '500',
            color: idx === 3 ? '#B91C1C' : '#132238',
            maxWidth: expCols[idx].w - 16,
          });
          rx -= expCols[idx].w;
        });
        y += 38;
      }
    }
    y += 24;
  }

  // --- Section 5: Sold Products Breakdown ---
  if (summary.sold_products.length > 0) {
    drawSectionHeader('خامساً: تفاصيل الأصناف المباعة في الفترة');
    const prodCols = [
      { label: 'اسم الصنف', w: 340 },
      { label: 'العملة', w: 150 },
      { label: 'المباع', w: 130 },
      { label: 'المرتجع', w: 130 },
      { label: 'صافي البيع', w: 185 },
      { label: 'تكلفة الجملة (ج.م)', w: 185 },
    ];

    const drawProdHeader = () => {
      ensureSpace(44);
      drawRect(MARGIN, y, CONTENT_W, 40, '#F1EFE9', '#D8D3C8');
      let rx = PAGE_W - MARGIN;
      for (const col of prodCols) {
        drawText(col.label, rx - 10, y + 20, { size: 15, weight: '700', color: '#132238' });
        rx -= col.w;
      }
      y += 40;
    };
    drawProdHeader();

    for (const sp of summary.sold_products) {
      if (y + 40 > BOTTOM_LIMIT) {
        ctx = createPage();
        y = MARGIN;
        drawProdHeader();
      }
      drawRect(MARGIN, y, CONTENT_W, 38, '#FFFFFF', '#E5E1D8');
      let rx = PAGE_W - MARGIN;
      const cells = [
        sp.product_name,
        sp.currency_name, // Currency name ONLY
        `${sp.pieces_sold}`,
        `${sp.pieces_returned}`,
        formatMoney(sp.net_sales, sp.currency_symbol),
        formatMoney(sp.wholesale_cost_egp, 'ج.م'),
      ];
      cells.forEach((val, idx) => {
        drawText(val, rx - 10, y + 19, {
          size: 15,
          weight: idx === 0 ? '700' : '500',
          color: '#132238',
          maxWidth: prodCols[idx].w - 18,
        });
        rx -= prodCols[idx].w;
      });
      y += 38;
    }
    y += 24;
  }

  // --- Section 6: Damage Logs ---
  if (summary.damage_logs.length > 0) {
    drawSectionHeader('سادساً: سجل القطع الهالكة والتالفة (بسعر الجملة)');
    const dmgCols = [
      { label: 'الصنف', w: 300 },
      { label: 'الكمية', w: 110 },
      { label: 'تكلفة الجملة', w: 180 },
      { label: 'المُسجّل', w: 190 },
      { label: 'السبب', w: 340 },
    ];
    const drawDmgHeader = () => {
      ensureSpace(44);
      drawRect(MARGIN, y, CONTENT_W, 40, '#F1EFE9', '#D8D3C8');
      let rx = PAGE_W - MARGIN;
      for (const col of dmgCols) {
        drawText(col.label, rx - 10, y + 20, { size: 15, weight: '700', color: '#132238' });
        rx -= col.w;
      }
      y += 40;
    };
    drawDmgHeader();

    for (const d of summary.damage_logs) {
      if (y + 40 > BOTTOM_LIMIT) {
        ctx = createPage();
        y = MARGIN;
        drawDmgHeader();
      }
      drawRect(MARGIN, y, CONTENT_W, 38, '#FFFFFF', '#E5E1D8');
      let rx = PAGE_W - MARGIN;
      const cells = [
        d.product_name_snapshot,
        `${d.quantity}`,
        formatMoney(d.total_wholesale_cost, 'ج.م'),
        d.reporter_name,
        d.reason,
      ];
      cells.forEach((val, idx) => {
        drawText(val, rx - 10, y + 19, {
          size: 15,
          weight: idx === 2 ? '700' : '500',
          color: idx === 2 ? '#B91C1C' : '#132238',
          maxWidth: dmgCols[idx].w - 18,
        });
        rx -= dmgCols[idx].w;
      });
      y += 38;
    }
    y += 24;
  }

  // --- Section 7: Supplier Goods Purchases ---
  if (summary.supplier_purchases && summary.supplier_purchases.length > 0 && summary.supplier_purchases_totals) {
    const spTotals = summary.supplier_purchases_totals;
    drawSectionHeader(
      `مشتريات البضائع من الموردين (${spTotals.orders_count} توريد · مسدد: ${formatMoney(spTotals.total_paid_egp, 'ج.م')})`
    );
    const spCols = [
      { label: 'التاريخ', w: 130 },
      { label: 'المورد', w: 200 },
      { label: 'الصنف', w: 230 },
      { label: 'الكمية', w: 90 },
      { label: 'الإجمالي', w: 160 },
      { label: 'المسدد', w: 160 },
      { label: 'المتبقي', w: 150 },
    ];
    const drawSpHeader = () => {
      ensureSpace(44);
      drawRect(MARGIN, y, CONTENT_W, 40, '#F1EFE9', '#D8D3C8');
      let rx = PAGE_W - MARGIN;
      for (const col of spCols) {
        drawText(col.label, rx - 10, y + 20, { size: 15, weight: '700', color: '#132238' });
        rx -= col.w;
      }
      y += 40;
    };
    drawSpHeader();

    for (const sp of summary.supplier_purchases) {
      if (y + 40 > BOTTOM_LIMIT) {
        ctx = createPage();
        y = MARGIN;
        drawSpHeader();
      }
      drawRect(MARGIN, y, CONTENT_W, 38, '#FFFFFF', '#E5E1D8');
      let rx = PAGE_W - MARGIN;
      const cells = [
        sp.order_date,
        sp.supplier_name,
        sp.item_name,
        `${sp.quantity}`,
        formatMoney(sp.total_cost_egp, 'ج.م'),
        formatMoney(sp.paid_egp, 'ج.م'),
        formatMoney(sp.remaining_egp, 'ج.م'),
      ];
      cells.forEach((val, idx) => {
        drawText(val, rx - 10, y + 19, {
          size: 14,
          weight: idx === 1 || idx === 4 || idx === 5 ? '700' : '500',
          color: idx === 5 ? '#047857' : idx === 6 && sp.remaining_egp > 0 ? '#B45309' : '#132238',
          maxWidth: spCols[idx].w - 16,
        });
        rx -= spCols[idx].w;
      });
      y += 38;
    }

    ensureSpace(44);
    drawRect(MARGIN, y, CONTENT_W, 40, colors.softBg, colors.accent);
    drawText(
      `الإجمالي: ${formatMoney(spTotals.total_cost_egp, 'ج.م')}  |  المسدد: ${formatMoney(spTotals.total_paid_egp, 'ج.م')}  |  المتبقي: ${formatMoney(spTotals.total_remaining_egp, 'ج.م')}`,
      PAGE_W - MARGIN - 14,
      y + 20,
      { size: 15, weight: '700', color: '#132238' }
    );
    y += 62;
  }

  // --- Section 8: Invoices Summary ---
  if (sortedInvoices.length > 0) {
    drawSectionHeader('سجل الفواتير التفصيلي');
    const invCols = [
      { label: 'الفاتورة', w: 120 },
      { label: 'الوقت', w: 120 },
      { label: 'البائع', w: 200 },
      { label: 'العملة', w: 140 },
      { label: 'الصافي', w: 170 },
      { label: 'الحالة / الملاحظات', w: 370 },
    ];
    const drawInvHeader = () => {
      ensureSpace(44);
      drawRect(MARGIN, y, CONTENT_W, 40, '#F1EFE9', '#D8D3C8');
      let rx = PAGE_W - MARGIN;
      for (const col of invCols) {
        drawText(col.label, rx - 10, y + 20, { size: 15, weight: '700', color: '#132238' });
        rx -= col.w;
      }
      y += 40;
    };
    drawInvHeader();

    for (const inv of sortedInvoices) {
      if (y + 40 > BOTTOM_LIMIT) {
        ctx = createPage();
        y = MARGIN;
        drawInvHeader();
      }
      drawRect(MARGIN, y, CONTENT_W, 38, '#FFFFFF', '#E5E1D8');
      let rx = PAGE_W - MARGIN;
      const statusText =
        inv.return_reasons.length > 0
          ? `${inv.status_label} — ${inv.return_reasons.join(' | ')}`
          : inv.status_label;
      const cells = [
        `#${inv.invoice_number}`,
        formatTimeOnly(inv.created_at),
        inv.seller_name,
        inv.currency_name, // Currency name ONLY
        formatMoney(inv.net_total, inv.currency_symbol),
        statusText,
      ];
      cells.forEach((val, idx) => {
        drawText(val, rx - 10, y + 19, {
          size: 14,
          weight: idx === 0 || idx === 4 ? '700' : '500',
          color: '#132238',
          maxWidth: invCols[idx].w - 16,
        });
        rx -= invCols[idx].w;
      });
      y += 38;
    }
  }

  // Add page numbers & build PDF
  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const totalPages = pages.length;
  pages.forEach((canvas, idx) => {
    const pCtx = canvas.getContext('2d')!;
    pCtx.save();
    pCtx.font = '600 14px "Cairo", "IBM Plex Sans Arabic", sans-serif';
    pCtx.fillStyle = '#64748B';
    pCtx.textAlign = 'center';
    pCtx.direction = 'rtl';
    pCtx.fillText(
      `${bazaarName} — التقرير المالي  |  ${reportTypeLabel} (${periodValue})${sellerFilterName ? `  |  البائع: ${sellerFilterName}` : ''}  |  صفحة ${idx + 1} من ${totalPages}`,
      PAGE_W / 2,
      PAGE_H - 42
    );
    pCtx.restore();

    if (idx > 0) pdf.addPage();
    const imgData = canvas.toDataURL('image/png');
    pdf.addImage(imgData, 'PNG', 0, 0, 210, 297, undefined, 'FAST');
  });

  const periodSlug = summary.period ?? 'today';
  const safeVal =
    periodSlug === 'range' && summary.from_date && summary.to_date
      ? `${summary.from_date}_to_${summary.to_date}`
      : (summary.period_value || new Date().toISOString().slice(0, 10)).replace(/[^a-zA-Z0-9_-]/g, '');
  const brandSlug = getBrandFileSlug(bazaarName);
  const filename =
    periodSlug === 'total'
      ? `${brandSlug}-total-report.pdf`
      : `${brandSlug}-${periodSlug}-${safeVal}.pdf`;
  pdf.save(filename);
}

export async function downloadAdminCommissionPdfReport(options: {
  report: import('../types.ts').DailyCommissionReport;
  ownerName: string;
  sellerFilterName?: string;
  bazaarName?: string | null;
  invoiceSortOrder?: 'asc' | 'desc';
}) {
  const { report, ownerName, sellerFilterName, bazaarName: bazaarNameOverride, invoiceSortOrder = 'asc' } = options;
  if (typeof document !== 'undefined' && 'fonts' in document) {
    await document.fonts.ready;
  }
  const colors = getActiveInvoiceColors();

  const sortedInvoices = [...report.invoices].sort((a, b) =>
    invoiceSortOrder === 'asc'
      ? a.invoice_number - b.invoice_number
      : b.invoice_number - a.invoice_number
  );

  const currencyMap = new Map<
    string,
    { currency_name: string; currency_symbol: string; net_sales: number; commission: number }
  >();
  for (const s of report.sellers) {
    for (const ct of s.currency_totals) {
      const cur = currencyMap.get(ct.currency_name) ?? {
        currency_name: ct.currency_name,
        currency_symbol: ct.currency_symbol,
        net_sales: 0,
        commission: 0,
      };
      cur.net_sales += ct.net_sales;
      cur.commission += ct.commission_amount;
      currencyMap.set(ct.currency_name, cur);
    }
  }
  const currencySummary = Array.from(currencyMap.values());

  const PAGE_W = 1240;
  const PAGE_H = 1754;
  const MARGIN = 60;
  const CONTENT_W = PAGE_W - MARGIN * 2;
  const BOTTOM_LIMIT = PAGE_H - 95;
  const pages: HTMLCanvasElement[] = [];

  const createPage = () => {
    const canvas = document.createElement('canvas');
    canvas.width = PAGE_W;
    canvas.height = PAGE_H;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    ctx.direction = 'rtl';
    ctx.textBaseline = 'middle';
    pages.push(canvas);
    return ctx;
  };

  let ctx = createPage();
  let y = MARGIN;

  const ensureSpace = (neededHeight: number) => {
    if (y + neededHeight > BOTTOM_LIMIT) {
      ctx = createPage();
      y = MARGIN;
    }
  };

  const drawText = (
    text: string,
    x: number,
    yPos: number,
    opts: {
      size?: number;
      weight?: string;
      color?: string;
      align?: CanvasTextAlign;
      maxWidth?: number;
    } = {}
  ) => {
    const { size = 20, weight = '500', color = '#132238', align = 'right', maxWidth } = opts;
    ctx.save();
    ctx.font = `${weight} ${size}px "Cairo", "IBM Plex Sans Arabic", sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.direction = 'rtl';
    if (maxWidth) {
      ctx.fillText(text, x, yPos, maxWidth);
    } else {
      ctx.fillText(text, x, yPos);
    }
    ctx.restore();
  };

  const drawRect = (x: number, yPos: number, w: number, h: number, fill: string, stroke?: string) => {
    ctx.save();
    ctx.fillStyle = fill;
    ctx.fillRect(x, yPos, w, h);
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x, yPos, w, h);
    }
    ctx.restore();
  };

  const drawSectionHeader = (title: string) => {
    ensureSpace(70);
    drawRect(MARGIN, y, CONTENT_W, 44, colors.primary);
    drawText(title, PAGE_W - MARGIN - 16, y + 22, { size: 20, weight: '700', color: colors.onPrimary });
    y += 54;
  };

  const bazaarName = getActiveBazaarName(bazaarNameOverride);
  const periodLabel = report.period_label || report.date;

  drawRect(MARGIN, y, CONTENT_W, 128, colors.primary);
  drawRect(MARGIN, y + 122, CONTENT_W, 6, colors.accent);
  drawText(`${bazaarName} — تقرير المبيعات والعمولات`, PAGE_W - MARGIN - 24, y + 36, {
    size: 28,
    weight: '700',
    color: colors.onPrimary,
    maxWidth: CONTENT_W - 48,
  });
  drawText(
    `الفترة: ${periodLabel}${sellerFilterName ? `  ·  البائع: ${sellerFilterName}` : ''}`,
    PAGE_W - MARGIN - 24,
    y + 74,
    { size: 18, weight: '700', color: colors.accentLight }
  );
  drawText(
    `المسؤول: ${ownerName}  ·  تاريخ الطباعة: ${formatDateTime(new Date().toISOString())}`,
    PAGE_W - MARGIN - 24,
    y + 104,
    { size: 16, weight: '500', color: colors.onPrimary }
  );
  y += 150;

  // Currency Summary
  drawSectionHeader('أولاً: إجمالي المبيعات والعمولات حسب العملة');
  if (currencySummary.length === 0) {
    ensureSpace(50);
    drawRect(MARGIN, y, CONTENT_W, 42, '#FAF8F3', '#E5E1D8');
    drawText('لا توجد مبيعات مسجلة في هذه الفترة.', PAGE_W - MARGIN - 16, y + 21, {
      size: 16,
      color: '#64748B',
    });
    y += 58;
  } else {
    for (const cs of currencySummary) {
      ensureSpace(46);
      drawRect(MARGIN, y, CONTENT_W, 42, '#FAF8F3', '#E5E1D8');
      drawText(cs.currency_name, PAGE_W - MARGIN - 16, y + 21, { size: 17, weight: '700' });
      drawText(
        `صافي المبيعات: ${formatMoney(cs.net_sales, cs.currency_symbol)}   |   العمولات: ${formatMoney(cs.commission, cs.currency_symbol)}`,
        MARGIN + 16,
        y + 21,
        { size: 16, weight: '700', color: '#047857', align: 'left' }
      );
      y += 46;
    }
    y += 16;
  }

  // Sellers Breakdown
  drawSectionHeader('ثانياً: ملخص مبيعات وعمولات البائعين');
  if (report.sellers.length === 0) {
    ensureSpace(50);
    drawRect(MARGIN, y, CONTENT_W, 42, '#FAF8F3', '#E5E1D8');
    drawText('لا توجد مبيعات للبائعين في هذه الفترة.', PAGE_W - MARGIN - 16, y + 21, {
      size: 16,
      color: '#64748B',
    });
    y += 58;
  } else {
    for (const s of report.sellers) {
      ensureSpace(46 + s.currency_totals.length * 36);
      drawRect(MARGIN, y, CONTENT_W, 40, '#F1EFE9', '#D8D3C8');
      drawText(
        `${s.seller_name} (${s.invoices_count} فاتورة · ${s.items_sold} قطعة · نسبة ${s.commission_rate}%)`,
        PAGE_W - MARGIN - 14,
        y + 20,
        { size: 16, weight: '700' }
      );
      y += 40;
      for (const ct of s.currency_totals) {
        drawRect(MARGIN, y, CONTENT_W, 36, '#FFFFFF', '#E5E1D8');
        drawText(ct.currency_name, PAGE_W - MARGIN - 18, y + 18, { size: 15, weight: '600' });
        drawText(
          `المبيعات: ${formatMoney(ct.net_sales, ct.currency_symbol)}  |  العمولة: ${formatMoney(ct.commission_amount, ct.currency_symbol)}`,
          MARGIN + 16,
          y + 18,
          { size: 15, weight: '700', color: '#047857', align: 'left' }
        );
        y += 36;
      }
      y += 10;
    }
    y += 14;
  }

  // Damage Logs
  if (report.damage_logs.length > 0) {
    drawSectionHeader(`ثالثاً: سجل الهالك (${report.total_damaged_pieces} قطعة · ${formatMoney(report.total_damage_cost_egp, 'ج.م')})`);
    for (const d of report.damage_logs) {
      ensureSpace(42);
      drawRect(MARGIN, y, CONTENT_W, 38, '#FFFFFF', '#E5E1D8');
      drawText(
        `${d.product_name_snapshot} (${d.quantity} قطعة) — ${d.reporter_name} — ${d.reason}`,
        PAGE_W - MARGIN - 14,
        y + 19,
        { size: 14, maxWidth: CONTENT_W - 220 }
      );
      drawText(formatMoney(d.total_wholesale_cost, 'ج.م'), MARGIN + 14, y + 19, {
        size: 14,
        weight: '700',
        color: '#B91C1C',
        align: 'left',
      });
      y += 38;
    }
    y += 18;
  }

  // Supplier Purchases
  if (report.supplier_purchases && report.supplier_purchases.length > 0 && report.supplier_purchases_totals) {
    const spTotals = report.supplier_purchases_totals;
    drawSectionHeader(
      `مشتريات البضائع من الموردين (التكلفة: ${formatMoney(spTotals.total_cost_egp, 'ج.م')} · المسدد: ${formatMoney(spTotals.total_paid_egp, 'ج.م')})`
    );
    for (const sp of report.supplier_purchases) {
      ensureSpace(42);
      drawRect(MARGIN, y, CONTENT_W, 38, '#FFFFFF', '#E5E1D8');
      drawText(
        `${sp.order_date}  ·  ${sp.supplier_name}  ·  ${sp.item_name} (${sp.quantity})`,
        PAGE_W - MARGIN - 14,
        y + 19,
        { size: 14, weight: '600', maxWidth: CONTENT_W - 290 }
      );
      drawText(
        `${formatMoney(sp.total_cost_egp, 'ج.م')} (مسدد: ${formatMoney(sp.paid_egp, 'ج.م')})`,
        MARGIN + 14,
        y + 19,
        { size: 14, weight: '700', color: '#047857', align: 'left' }
      );
      y += 38;
    }
    y += 18;
  }

  // Invoices
  if (sortedInvoices.length > 0) {
    drawSectionHeader('تفاصيل الفواتير');
    for (const inv of sortedInvoices) {
      ensureSpace(42);
      drawRect(MARGIN, y, CONTENT_W, 38, '#FFFFFF', '#E5E1D8');
      drawText(
        `#${inv.invoice_number}  ·  ${inv.created_at.slice(0, 10)} ${formatTimeOnly(inv.created_at)}  ·  ${inv.seller_name}  ·  ${inv.currency_name}`,
        PAGE_W - MARGIN - 14,
        y + 19,
        { size: 14, weight: '600', maxWidth: CONTENT_W - 240 }
      );
      drawText(`${formatMoney(inv.net_total, inv.currency_symbol)} (${inv.status_label})`, MARGIN + 14, y + 19, {
        size: 14,
        weight: '700',
        align: 'left',
      });
      y += 38;
    }
  }

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const totalPages = pages.length;
  pages.forEach((canvas, idx) => {
    const pCtx = canvas.getContext('2d')!;
    pCtx.save();
    pCtx.font = '600 14px "Cairo", "IBM Plex Sans Arabic", sans-serif';
    pCtx.fillStyle = '#64748B';
    pCtx.textAlign = 'center';
    pCtx.direction = 'rtl';
    pCtx.fillText(
      `${bazaarName} — ${periodLabel}${sellerFilterName ? `  |  البائع: ${sellerFilterName}` : ''}  |  صفحة ${idx + 1} من ${totalPages}`,
      PAGE_W / 2,
      PAGE_H - 42
    );
    pCtx.restore();

    if (idx > 0) pdf.addPage();
    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, 210, 297, undefined, 'FAST');
  });

  const safeVal = periodLabel.replace(/[^\w\u0600-\u06FF-]+/g, '-');
  pdf.save(`${getBrandFileSlug(bazaarName)}-report-${safeVal}.pdf`);
}
