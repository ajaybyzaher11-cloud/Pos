import { jsPDF } from 'jspdf';
import { formatDateTime, formatMoney } from '../api.ts';
import type { SupplierItem, SupplierOrderItem } from '../types.ts';
import { getActiveBazaarName, getActiveInvoiceColors, getBrandFileSlug } from './branding.ts';
import { executeSmartPrint } from './printSheet.ts';

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function getSupplierPrintStyles(): string {
  const colors = getActiveInvoiceColors();
  return `
    @page { size: A4 portrait; margin: 14mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      font-family: 'Cairo', 'IBM Plex Sans Arabic', Tahoma, Arial, sans-serif;
      direction: rtl;
      color: #132238;
      background: #ffffff;
      font-size: 12px;
      line-height: 1.55;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .header {
      background: ${colors.primary};
      color: ${colors.onPrimary};
      padding: 16px 20px;
      border-bottom: 4px solid ${colors.accent};
      border-radius: 8px;
      margin-bottom: 16px;
    }
    .header h1 { margin: 0 0 4px; font-size: 20px; font-weight: 800; color: ${colors.onPrimary}; }
    .header .sub { color: ${colors.accentLight}; font-size: 13px; font-weight: 700; }
    .header .meta { color: ${colors.onPrimary}; opacity: 0.85; font-size: 11px; margin-top: 4px; }
    .box {
      border: 1px solid #E5E1D8;
      background: ${colors.softBg};
      border-radius: 8px;
      padding: 12px 14px;
      margin-bottom: 14px;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
      margin-bottom: 14px;
    }
    .kpi {
      border: 1px solid #E5E1D8;
      background: ${colors.softBg};
      border-radius: 8px;
      padding: 10px 12px;
    }
    .kpi .label { font-size: 11px; color: #64748B; font-weight: 600; }
    .kpi .val { font-size: 16px; font-weight: 800; margin-top: 2px; font-variant-numeric: tabular-nums; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 14px; font-size: 11px; }
    th, td { border: 1px solid #E5E1D8; padding: 7px 9px; text-align: right; }
    th { background: ${colors.softBg}; font-weight: 700; color: ${colors.primary}; }
    .num { font-variant-numeric: tabular-nums; font-weight: 700; }
    .green { color: #047857; }
    .red { color: #B91C1C; }
    .amber { color: #B45309; }
    .footer {
      margin-top: 18px;
      padding-top: 8px;
      border-top: 1px dashed #CBD5E1;
      text-align: center;
      font-size: 10px;
      color: #64748B;
    }
  `;
}

export async function downloadSupplierOrderPdf(order: SupplierOrderItem): Promise<void> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    await document.fonts.ready;
  }

  const PAGE_W = 1240;
  const PAGE_H = 1754;
  const MARGIN = 60;
  const CONTENT_W = PAGE_W - MARGIN * 2;
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W;
  canvas.height = PAGE_H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  ctx.direction = 'rtl';
  ctx.textBaseline = 'middle';

  const drawText = (
    text: string,
    x: number,
    yPos: number,
    opts: { size?: number; weight?: string; color?: string; align?: CanvasTextAlign; maxWidth?: number } = {}
  ) => {
    const { size = 18, weight = '600', color = '#132238', align = 'right', maxWidth } = opts;
    ctx.save();
    ctx.font = `${weight} ${size}px "Cairo", "IBM Plex Sans Arabic", sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.direction = 'rtl';
    if (maxWidth) ctx.fillText(text, x, yPos, maxWidth);
    else ctx.fillText(text, x, yPos);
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

  let y = MARGIN;
  const statusLabel = order.status === 'RECEIVED' ? 'تم الاستلام' : 'طلبية قيد الانتظار';

  const bazaarName = getActiveBazaarName();
  const colors = getActiveInvoiceColors();
  drawRect(MARGIN, y, CONTENT_W, 130, colors.primary);
  drawRect(MARGIN, y + 124, CONTENT_W, 6, colors.accent);
  drawText(`${bazaarName} — فاتورة شراء وتوريد بضاعة`, PAGE_W - MARGIN - 24, y + 38, {
    size: 28,
    weight: '700',
    color: colors.onPrimary,
    maxWidth: CONTENT_W - 48,
  });
  drawText(`رقم السند: #SUP-${order.id}  ·  الحالة: ${statusLabel}`, PAGE_W - MARGIN - 24, y + 78, {
    size: 18,
    weight: '700',
    color: colors.accentLight,
  });
  drawText(`تاريخ الطباعة: ${formatDateTime(new Date().toISOString())}`, PAGE_W - MARGIN - 24, y + 108, {
    size: 15,
    weight: '500',
    color: colors.onPrimary,
  });
  y += 154;

  // Info Card
  const boxH = order.notes ? 128 : 96;
  drawRect(MARGIN, y, CONTENT_W, boxH, colors.softBg, '#E5E1D8');
  drawText(
    `المورد / التاجر: ${order.supplier_name}${order.supplier_phone ? ` (${order.supplier_phone})` : ''}`,
    PAGE_W - MARGIN - 20,
    y + 30,
    { size: 18, weight: '700', maxWidth: CONTENT_W - 40 }
  );
  drawText(
    `تاريخ الطلب / الشراء: ${order.order_date}${order.received_at ? `   ·   تاريخ الاستلام: ${order.received_at.slice(0, 10)}` : ''}`,
    PAGE_W - MARGIN - 20,
    y + 66,
    { size: 17, maxWidth: CONTENT_W - 40 }
  );
  if (order.notes) {
    drawText(`ملاحظات: ${order.notes}`, PAGE_W - MARGIN - 20, y + 100, {
      size: 16,
      color: '#475569',
      maxWidth: CONTENT_W - 40,
    });
  }
  y += boxH + 22;

  // Item Table
  const cols = [
    { label: 'الصنف / البضاعة', w: 380 },
    { label: 'الفئة', w: 170 },
    { label: 'الكمية', w: 150 },
    { label: 'تكلفة القطعة', w: 200 },
    { label: 'التكلفة الإجمالية', w: 220 },
  ];
  drawRect(MARGIN, y, CONTENT_W, 44, '#F1EFE9', '#D8D3C8');
  let rx = PAGE_W - MARGIN;
  for (const col of cols) {
    drawText(col.label, rx - 14, y + 22, { size: 16, weight: '700' });
    rx -= col.w;
  }
  y += 44;

  drawRect(MARGIN, y, CONTENT_W, 50, '#FFFFFF', '#E5E1D8');
  const rowVals = [
    `${order.item_name}${order.product_sku ? ` (${order.product_sku})` : ''}`,
    order.category || 'عام',
    `${order.quantity} قطعة`,
    formatMoney(order.unit_cost_egp, 'ج.م'),
    formatMoney(order.total_cost_egp, 'ج.م'),
  ];
  rx = PAGE_W - MARGIN;
  rowVals.forEach((val, idx) => {
    drawText(val, rx - 14, y + 25, {
      size: 16,
      weight: idx === 0 || idx === 4 ? '700' : '500',
      maxWidth: cols[idx].w - 22,
    });
    rx -= cols[idx].w;
  });
  y += 76;

  // KPI Grid
  const gap = 16;
  const kpiW = (CONTENT_W - gap * 2) / 3;
  const kpis = [
    { label: 'إجمالي قيمة البضاعة', value: formatMoney(order.total_cost_egp, 'ج.م'), color: '#132238' },
    { label: 'إجمالي المبلغ المدفوع للتاجر', value: formatMoney(order.paid_egp, 'ج.م'), color: '#047857' },
    {
      label: 'المتبقي المستحق',
      value: formatMoney(order.remaining_egp, 'ج.م'),
      color: order.remaining_egp > 0 ? '#B91C1C' : '#047857',
    },
  ];
  kpis.forEach((k, idx) => {
    const cx = PAGE_W - MARGIN - kpiW - idx * (kpiW + gap);
    drawRect(cx, y, kpiW, 102, '#FAF8F3', '#E5E1D8');
    drawText(k.label, cx + kpiW - 16, y + 32, { size: 16, color: '#64748B' });
    drawText(k.value, cx + kpiW - 16, y + 72, { size: 24, weight: '700', color: k.color });
  });

  drawText(`${bazaarName} — مستند توريد بضاعة رسمي`, PAGE_W / 2, PAGE_H - 44, {
    size: 14,
    color: '#64748B',
    align: 'center',
  });

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, 210, 297, undefined, 'FAST');
  pdf.save(`${getBrandFileSlug(bazaarName)}-supplier-order-${order.id}.pdf`);
}

export async function downloadSupplierStatementPdf(
  supplier: SupplierItem,
  orders: SupplierOrderItem[]
): Promise<void> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    await document.fonts.ready;
  }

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

  const ensureSpace = (needed: number) => {
    if (y + needed > BOTTOM_LIMIT) {
      ctx = createPage();
      y = MARGIN;
    }
  };

  const drawText = (
    text: string,
    x: number,
    yPos: number,
    opts: { size?: number; weight?: string; color?: string; align?: CanvasTextAlign; maxWidth?: number } = {}
  ) => {
    const { size = 16, weight = '600', color = '#132238', align = 'right', maxWidth } = opts;
    ctx.save();
    ctx.font = `${weight} ${size}px "Cairo", "IBM Plex Sans Arabic", sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.direction = 'rtl';
    if (maxWidth) ctx.fillText(text, x, yPos, maxWidth);
    else ctx.fillText(text, x, yPos);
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

  const bazaarName = getActiveBazaarName();
  const colors = getActiveInvoiceColors();
  // Header
  drawRect(MARGIN, y, CONTENT_W, 130, colors.primary);
  drawRect(MARGIN, y + 124, CONTENT_W, 6, colors.accent);
  drawText(`${bazaarName} — كشف حساب مورد / تاجر`, PAGE_W - MARGIN - 24, y + 38, {
    size: 28,
    weight: '700',
    color: colors.onPrimary,
    maxWidth: CONTENT_W - 48,
  });
  drawText(
    `${supplier.name}${supplier.specialty ? `  ·  ${supplier.specialty}` : ''}`,
    PAGE_W - MARGIN - 24,
    y + 78,
    { size: 19, weight: '700', color: colors.accentLight }
  );
  drawText(
    `${supplier.phone ? `هاتف: ${supplier.phone}  ·  ` : ''}تاريخ الطباعة: ${formatDateTime(new Date().toISOString())}`,
    PAGE_W - MARGIN - 24,
    y + 108,
    { size: 15, weight: '500', color: colors.onPrimary }
  );
  y += 152;

  // KPIs
  const gap = 16;
  const kpiW = (CONTENT_W - gap * 2) / 3;
  const kpis = [
    { label: 'إجمالي قيمة البضائع', value: formatMoney(supplier.total_cost_egp, 'ج.م'), color: '#132238' },
    { label: 'إجمالي المدفوع', value: formatMoney(supplier.total_paid_egp, 'ج.م'), color: '#047857' },
    {
      label: 'الرصيد المتبقي',
      value: formatMoney(supplier.balance_due_egp, 'ج.م'),
      color: supplier.balance_due_egp > 0 ? '#B91C1C' : '#047857',
    },
  ];
  kpis.forEach((k, idx) => {
    const cx = PAGE_W - MARGIN - kpiW - idx * (kpiW + gap);
    drawRect(cx, y, kpiW, 96, '#FAF8F3', '#E5E1D8');
    drawText(k.label, cx + kpiW - 14, y + 28, { size: 15, color: '#64748B' });
    drawText(k.value, cx + kpiW - 14, y + 66, { size: 22, weight: '700', color: k.color });
  });
  y += 118;

  const cols = [
    { label: 'رقم', w: 90 },
    { label: 'التاريخ', w: 140 },
    { label: 'البضاعة', w: 300 },
    { label: 'الكمية', w: 95 },
    { label: 'التكلفة الإجمالية', w: 170 },
    { label: 'المدفوع', w: 165 },
    { label: 'المتبقي', w: 160 },
  ];

  const drawHeader = () => {
    ensureSpace(46);
    drawRect(MARGIN, y, CONTENT_W, 42, '#F1EFE9', '#D8D3C8');
    let rx = PAGE_W - MARGIN;
    for (const col of cols) {
      drawText(col.label, rx - 10, y + 21, { size: 15, weight: '700' });
      rx -= col.w;
    }
    y += 42;
  };
  drawHeader();

  if (orders.length === 0) {
    ensureSpace(46);
    drawRect(MARGIN, y, CONTENT_W, 44, '#FAF8F3', '#E5E1D8');
    drawText('لا توجد شحنات مسجلة لهذا التاجر.', PAGE_W / 2, y + 22, {
      size: 16,
      color: '#64748B',
      align: 'center',
    });
  } else {
    for (const o of orders) {
      if (y + 42 > BOTTOM_LIMIT) {
        ctx = createPage();
        y = MARGIN;
        drawHeader();
      }
      drawRect(MARGIN, y, CONTENT_W, 40, '#FFFFFF', '#E5E1D8');
      const vals = [
        `#${o.id}`,
        o.order_date,
        o.item_name,
        String(o.quantity),
        formatMoney(o.total_cost_egp, 'ج.م'),
        formatMoney(o.paid_egp, 'ج.م'),
        formatMoney(o.remaining_egp, 'ج.م'),
      ];
      let rx = PAGE_W - MARGIN;
      vals.forEach((val, idx) => {
        drawText(val, rx - 10, y + 20, {
          size: 14,
          weight: idx === 2 || idx === 5 || idx === 6 ? '700' : '500',
          color: idx === 5 ? '#047857' : idx === 6 ? (o.remaining_egp > 0 ? '#B91C1C' : '#047857') : '#132238',
          maxWidth: cols[idx].w - 16,
        });
        rx -= cols[idx].w;
      });
      y += 40;
    }
  }

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  pages.forEach((canvas, idx) => {
    const pCtx = canvas.getContext('2d')!;
    pCtx.save();
    pCtx.font = '600 14px "Cairo", "IBM Plex Sans Arabic", sans-serif';
    pCtx.fillStyle = '#64748B';
    pCtx.textAlign = 'center';
    pCtx.direction = 'rtl';
    pCtx.fillText(
      `${bazaarName} — كشف حساب ${supplier.name}  |  صفحة ${idx + 1} من ${pages.length}`,
      PAGE_W / 2,
      PAGE_H - 42
    );
    pCtx.restore();

    if (idx > 0) pdf.addPage();
    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, 210, 297, undefined, 'FAST');
  });

  pdf.save(`${getBrandFileSlug(bazaarName)}-supplier-statement-${supplier.id}.pdf`);
}

export async function printSupplierOrderInvoice(order: SupplierOrderItem): Promise<void> {
  const bazaarName = getActiveBazaarName();
  const safeBazaar = `<bdi>${escapeHtml(bazaarName)}</bdi>`;
  const statusLabel = order.status === 'RECEIVED' ? 'تم الاستلام' : 'طلبية قيد الانتظار';
  const htmlBody = `
    <div class="header">
      <h1>${safeBazaar} — فاتورة شراء وتوريد بضاعة</h1>
      <div class="sub">رقم السند: #SUP-${order.id} · الحالة: ${escapeHtml(statusLabel)}</div>
      <div class="meta">تاريخ الطباعة: ${escapeHtml(formatDateTime(new Date().toISOString()))}</div>
    </div>

    <div class="box">
      <div><strong>المورد / التاجر:</strong> ${escapeHtml(order.supplier_name)}${order.supplier_phone ? ` (${escapeHtml(order.supplier_phone)})` : ''}</div>
      <div><strong>تاريخ الطلب / الشراء:</strong> <span class="num">${escapeHtml(order.order_date)}</span>
        ${order.received_at ? ` · <strong>تاريخ الاستلام:</strong> <span class="num">${escapeHtml(order.received_at.slice(0, 10))}</span>` : ''}
      </div>
      ${order.notes ? `<div><strong>ملاحظات:</strong> ${escapeHtml(order.notes)}</div>` : ''}
    </div>

    <table>
      <thead>
        <tr>
          <th>الصنف / البضاعة</th>
          <th>الفئة</th>
          <th>الكمية</th>
          <th>تكلفة القطعة (جملة)</th>
          <th>التكلفة الإجمالية</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>${escapeHtml(order.item_name)}</strong>${order.product_sku ? ` (${escapeHtml(order.product_sku)})` : ''}</td>
          <td>${escapeHtml(order.category || 'عام')}</td>
          <td class="num">${order.quantity} قطعة</td>
          <td class="num">${escapeHtml(formatMoney(order.unit_cost_egp, 'ج.م'))}</td>
          <td class="num">${escapeHtml(formatMoney(order.total_cost_egp, 'ج.م'))}</td>
        </tr>
      </tbody>
    </table>

    <div class="grid">
      <div class="kpi">
        <div class="label">إجمالي قيمة البضاعة</div>
        <div class="val">${escapeHtml(formatMoney(order.total_cost_egp, 'ج.م'))}</div>
      </div>
      <div class="kpi">
        <div class="label">إجمالي المبلغ المدفوع للتاجر</div>
        <div class="val green">${escapeHtml(formatMoney(order.paid_egp, 'ج.م'))}</div>
      </div>
      <div class="kpi">
        <div class="label">المتبقي المستحق</div>
        <div class="val ${order.remaining_egp > 0 ? 'red' : 'green'}">${escapeHtml(formatMoney(order.remaining_egp, 'ج.م'))}</div>
      </div>
    </div>

    <div class="footer">${safeBazaar} — مستند توريد بضاعة رسمي</div>
  `;

  await executeSmartPrint({
    title: `${bazaarName} — فاتورة شراء بضاعة #${order.id} — ${order.supplier_name}`,
    htmlBody,
    rawStyles: getSupplierPrintStyles(),
    onDownloadPdf: () => downloadSupplierOrderPdf(order),
  });
}

export async function printSupplierStatement(
  supplier: SupplierItem,
  orders: SupplierOrderItem[]
): Promise<void> {
  const bazaarName = getActiveBazaarName();
  const safeBazaar = `<bdi>${escapeHtml(bazaarName)}</bdi>`;
  const rowsHtml =
    orders.length === 0
      ? `<tr><td colspan="7" style="text-align:center;color:#64748B;">لا توجد شحنات مسجلة لهذا التاجر.</td></tr>`
      : orders
          .map(
            (o) => `<tr>
              <td class="num">#${o.id}</td>
              <td class="num">${escapeHtml(o.order_date)}</td>
              <td><strong>${escapeHtml(o.item_name)}</strong></td>
              <td class="num">${o.quantity}</td>
              <td class="num">${escapeHtml(formatMoney(o.total_cost_egp, 'ج.م'))}</td>
              <td class="num green">${escapeHtml(formatMoney(o.paid_egp, 'ج.م'))}</td>
              <td class="num ${o.remaining_egp > 0 ? 'red' : 'green'}">${escapeHtml(formatMoney(o.remaining_egp, 'ج.م'))}</td>
            </tr>`
          )
          .join('');

  const htmlBody = `
    <div class="header">
      <h1>${safeBazaar} — كشف حساب مورد / تاجر</h1>
      <div class="sub">${escapeHtml(supplier.name)}${supplier.specialty ? ` · ${escapeHtml(supplier.specialty)}` : ''}</div>
      <div class="meta">${supplier.phone ? `هاتف: ${escapeHtml(supplier.phone)} · ` : ''}تاريخ الطباعة: ${escapeHtml(formatDateTime(new Date().toISOString()))}</div>
    </div>

    <div class="grid">
      <div class="kpi">
        <div class="label">إجمالي قيمة البضائع</div>
        <div class="val">${escapeHtml(formatMoney(supplier.total_cost_egp, 'ج.م'))}</div>
      </div>
      <div class="kpi">
        <div class="label">إجمالي المدفوع</div>
        <div class="val green">${escapeHtml(formatMoney(supplier.total_paid_egp, 'ج.م'))}</div>
      </div>
      <div class="kpi">
        <div class="label">الرصيد المتبقي</div>
        <div class="val ${supplier.balance_due_egp > 0 ? 'red' : 'green'}">${escapeHtml(formatMoney(supplier.balance_due_egp, 'ج.م'))}</div>
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th>رقم</th>
          <th>التاريخ</th>
          <th>البضاعة</th>
          <th>الكمية</th>
          <th>التكلفة الإجمالية</th>
          <th>المدفوع</th>
          <th>المتبقي</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>

    <div class="footer">${safeBazaar} — كشف حساب الموردين والتجار</div>
  `;

  await executeSmartPrint({
    title: `${bazaarName} — كشف حساب التاجر — ${supplier.name}`,
    htmlBody,
    rawStyles: getSupplierPrintStyles(),
    onDownloadPdf: () => downloadSupplierStatementPdf(supplier, orders),
  });
}
