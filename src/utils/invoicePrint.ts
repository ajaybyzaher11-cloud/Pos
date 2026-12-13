import { jsPDF } from 'jspdf';
import { formatDateTime, formatMoney } from '../api.ts';
import type { Invoice } from '../types.ts';
import { executeSmartPrint } from './printSheet.ts';

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const INVOICE_PRINT_STYLES = `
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
  .receipt-wrap {
    max-width: 180mm;
    margin: 0 auto;
  }
  .header {
    background: #132238;
    color: #ffffff;
    padding: 16px 20px;
    border-bottom: 4px solid #C89B3C;
    border-radius: 8px;
    margin-bottom: 14px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }
  .header h1 { margin: 0 0 4px; font-size: 20px; font-weight: 800; }
  .header .sub { color: #E5BD67; font-size: 13px; font-weight: 700; }
  .header .badge {
    background: rgba(255,255,255,0.12);
    border: 1px solid #C89B3C;
    color: #FFFFFF;
    padding: 6px 12px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
  }
  .info-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 8px 16px;
    border: 1px solid #E5E1D8;
    background: #FAF8F3;
    border-radius: 8px;
    padding: 12px 14px;
    margin-bottom: 14px;
    font-size: 12px;
  }
  .num { font-variant-numeric: tabular-nums; font-weight: 700; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 14px; font-size: 12px; }
  th, td { border: 1px solid #E5E1D8; padding: 8px 10px; text-align: right; }
  th { background: #F1EFE9; font-weight: 700; color: #132238; }
  .totals-box {
    border: 1px solid #E5E1D8;
    background: #FAF8F3;
    border-radius: 8px;
    padding: 12px 16px;
    margin-bottom: 14px;
  }
  .total-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 4px 0;
    font-size: 12px;
  }
  .total-row.final {
    margin-top: 6px;
    padding-top: 8px;
    border-top: 1px solid #D8D3C8;
    font-size: 16px;
    font-weight: 800;
    color: #132238;
  }
  .amber { color: #B45309; }
  .green { color: #047857; }
  .return-note {
    border: 1px dashed #C89B3C;
    background: #FFFDF8;
    border-radius: 8px;
    padding: 10px 14px;
    text-align: center;
    font-size: 11px;
    color: #475569;
  }
  .footer {
    margin-top: 14px;
    text-align: center;
    font-size: 10px;
    color: #64748B;
  }
`;

export async function downloadSalesInvoicePdf(invoice: Invoice): Promise<void> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    await document.fonts.ready;
  }

  const hasReturns = invoice.items.some((i) => i.returned_quantity > 0);
  const netPieces = invoice.items.reduce(
    (acc, i) => acc + Math.max(0, i.quantity - i.returned_quantity),
    0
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
    opts: {
      size?: number;
      weight?: string;
      color?: string;
      align?: CanvasTextAlign;
      maxWidth?: number;
    } = {}
  ) => {
    const { size = 18, weight = '600', color = '#132238', align = 'right', maxWidth } = opts;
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

  // Header Banner
  drawRect(MARGIN, y, CONTENT_W, 126, '#132238');
  drawRect(MARGIN, y + 120, CONTENT_W, 6, '#C89B3C');
  drawText('بازار كليوباترا — فاتورة مبيعات', PAGE_W - MARGIN - 24, y + 38, {
    size: 30,
    weight: '700',
    color: '#FFFFFF',
  });
  drawText(`رقم الفاتورة المرجعي: #${invoice.invoice_number}`, PAGE_W - MARGIN - 24, y + 80, {
    size: 20,
    weight: '700',
    color: '#E5BD67',
  });
  drawRect(MARGIN + 22, y + 36, 175, 48, '#233856', '#C89B3C');
  drawText(invoice.status_label, MARGIN + 22 + 87.5, y + 60, {
    size: 18,
    weight: '700',
    color: '#FFFFFF',
    align: 'center',
    maxWidth: 160,
  });
  y += 148;

  // Info Card
  drawRect(MARGIN, y, CONTENT_W, 96, '#FAF8F3', '#E5E1D8');
  drawText(`تاريخ البيع: ${formatDateTime(invoice.created_at)}`, PAGE_W - MARGIN - 20, y + 30, {
    size: 17,
    maxWidth: CONTENT_W / 2 - 30,
  });
  drawText(`اسم البائع: ${invoice.seller_name}`, PAGE_W / 2 - 20, y + 30, {
    size: 17,
    maxWidth: CONTENT_W / 2 - 30,
  });
  drawText(`عملة الفاتورة: ${invoice.currency_name}`, PAGE_W - MARGIN - 20, y + 66, {
    size: 17,
    maxWidth: CONTENT_W / 2 - 30,
  });
  drawText(`إجمالي القطع الصافية: ${netPieces} قطعة`, PAGE_W / 2 - 20, y + 66, {
    size: 17,
    maxWidth: CONTENT_W / 2 - 30,
  });
  y += 118;

  // Items Table
  const cols = hasReturns
    ? [
        { label: 'الصنف', w: 400 },
        { label: 'الكمية', w: 110 },
        { label: 'المرتجع', w: 110 },
        { label: 'الصافي', w: 110 },
        { label: 'سعر القطعة', w: 190 },
        { label: 'الإجمالي', w: 200 },
      ]
    : [
        { label: 'الصنف', w: 510 },
        { label: 'الكمية', w: 140 },
        { label: 'سعر القطعة', w: 230 },
        { label: 'الإجمالي', w: 240 },
      ];

  const drawItemsHeader = () => {
    ensureSpace(48);
    drawRect(MARGIN, y, CONTENT_W, 44, '#F1EFE9', '#D8D3C8');
    let rx = PAGE_W - MARGIN;
    for (const col of cols) {
      drawText(col.label, rx - 14, y + 22, { size: 17, weight: '700' });
      rx -= col.w;
    }
    y += 44;
  };
  drawItemsHeader();

  for (const item of invoice.items) {
    if (y + 46 > BOTTOM_LIMIT) {
      ctx = createPage();
      y = MARGIN;
      drawItemsHeader();
    }
    const activeQty = Math.max(0, item.quantity - item.returned_quantity);
    const lineTotal = activeQty * item.unit_sell_price;
    drawRect(MARGIN, y, CONTENT_W, 44, '#FFFFFF', '#E5E1D8');

    const cells = hasReturns
      ? [
          item.product_name_snapshot,
          String(item.quantity),
          String(item.returned_quantity),
          String(activeQty),
          formatMoney(item.unit_sell_price, item.currency_symbol),
          formatMoney(lineTotal, item.currency_symbol),
        ]
      : [
          item.product_name_snapshot,
          String(item.quantity),
          formatMoney(item.unit_sell_price, item.currency_symbol),
          formatMoney(lineTotal, item.currency_symbol),
        ];

    let rx = PAGE_W - MARGIN;
    cells.forEach((val, idx) => {
      const isLast = idx === cells.length - 1;
      const isReturnedCol = hasReturns && idx === 2;
      drawText(val, rx - 14, y + 22, {
        size: 16,
        weight: idx === 0 || isLast ? '700' : '500',
        color: isReturnedCol && item.returned_quantity > 0 ? '#B45309' : '#132238',
        maxWidth: cols[idx].w - 22,
      });
      rx -= cols[idx].w;
    });
    y += 44;
  }

  y += 18;
  ensureSpace(hasReturns ? 120 : 80);

  if (hasReturns) {
    drawRect(MARGIN, y, CONTENT_W, 44, '#FAF8F3', '#E5E1D8');
    drawText('إجمالي الفاتورة قبل المرتجع:', PAGE_W - MARGIN - 16, y + 22, { size: 17 });
    drawText(formatMoney(invoice.gross_total, invoice.currency_symbol), MARGIN + 16, y + 22, {
      size: 18,
      weight: '700',
      align: 'left',
    });
    y += 44;
  }

  drawRect(MARGIN, y, CONTENT_W, 56, '#ECFDF5', '#A7F3D0');
  drawText(`الإجمالي الصافي (${invoice.currency_name}):`, PAGE_W - MARGIN - 16, y + 28, {
    size: 21,
    weight: '700',
    color: '#132238',
  });
  drawText(formatMoney(invoice.net_total, invoice.currency_symbol), MARGIN + 16, y + 28, {
    size: 24,
    weight: '700',
    color: '#047857',
    align: 'left',
  });
  y += 74;

  ensureSpace(64);
  drawRect(MARGIN, y, CONTENT_W, 50, '#FFFDF8', '#C89B3C');
  drawText(
    `يُرجى الاحتفاظ بهذه الفاتورة وإبراز رقمها المرجعي (#${invoice.invoice_number}) عند طلب المراجعة أو الاسترجاع.`,
    PAGE_W / 2,
    y + 25,
    { size: 15, weight: '600', color: '#475569', align: 'center', maxWidth: CONTENT_W - 24 }
  );

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  pages.forEach((canvas, idx) => {
    const pCtx = canvas.getContext('2d')!;
    pCtx.save();
    pCtx.font = '600 14px "Cairo", "IBM Plex Sans Arabic", sans-serif';
    pCtx.fillStyle = '#64748B';
    pCtx.textAlign = 'center';
    pCtx.direction = 'rtl';
    pCtx.fillText(
      `شكراً لزيارتكم بازار كليوباترا · تاريخ الطباعة: ${formatDateTime(new Date().toISOString())}`,
      PAGE_W / 2,
      PAGE_H - 40
    );
    pCtx.restore();

    if (idx > 0) pdf.addPage();
    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, 210, 297, undefined, 'FAST');
  });

  pdf.save(`cleopatra-invoice-${invoice.invoice_number}.pdf`);
}

function buildSalesInvoiceBody(invoice: Invoice): string {
  const hasReturns = invoice.items.some((i) => i.returned_quantity > 0);
  const netPieces = invoice.items.reduce((acc, i) => acc + Math.max(0, i.quantity - i.returned_quantity), 0);

  const rowsHtml = invoice.items
    .map((item) => {
      const activeQty = Math.max(0, item.quantity - item.returned_quantity);
      const lineTotal = activeQty * item.unit_sell_price;
      return `<tr>
        <td><strong>${escapeHtml(item.product_name_snapshot)}</strong></td>
        <td class="num">${item.quantity}</td>
        ${hasReturns ? `<td class="num amber">${item.returned_quantity}</td><td class="num">${activeQty}</td>` : ''}
        <td class="num">${escapeHtml(formatMoney(item.unit_sell_price, item.currency_symbol))}</td>
        <td class="num">${escapeHtml(formatMoney(lineTotal, item.currency_symbol))}</td>
      </tr>`;
    })
    .join('');

  return `<div class="receipt-wrap">
    <div class="header">
      <div>
        <h1>بازار كليوباترا — فاتورة مبيعات</h1>
        <div class="sub">رقم الفاتورة المرجعي: <span class="num">#${invoice.invoice_number}</span></div>
      </div>
      <div class="badge">${escapeHtml(invoice.status_label)}</div>
    </div>

    <div class="info-grid">
      <div><strong>تاريخ ووقت البيع:</strong> <span class="num">${escapeHtml(formatDateTime(invoice.created_at))}</span></div>
      <div><strong>اسم البائع:</strong> ${escapeHtml(invoice.seller_name)}</div>
      <div><strong>عملة الفاتورة:</strong> ${escapeHtml(invoice.currency_name)}</div>
      <div><strong>إجمالي القطع الصافية:</strong> <span class="num">${netPieces} قطعة</span></div>
    </div>

    <table>
      <thead>
        <tr>
          <th>الصنف</th>
          <th>الكمية</th>
          ${hasReturns ? '<th>المرتجع</th><th>الصافي</th>' : ''}
          <th>سعر القطعة</th>
          <th>الإجمالي</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>

    <div class="totals-box">
      ${
        hasReturns
          ? `<div class="total-row">
              <span>إجمالي الفاتورة قبل المرتجع:</span>
              <span class="num">${escapeHtml(formatMoney(invoice.gross_total, invoice.currency_symbol))}</span>
            </div>`
          : ''
      }
      <div class="total-row final">
        <span>الإجمالي الصافي (${escapeHtml(invoice.currency_name)}):</span>
        <span class="num green">${escapeHtml(formatMoney(invoice.net_total, invoice.currency_symbol))}</span>
      </div>
    </div>

    <div class="return-note">
      يُرجى الاحتفاظ بهذه الفاتورة وإبراز رقمها المرجعي (<strong class="num">#${invoice.invoice_number}</strong>) عند طلب المراجعة أو الاسترجاع.
    </div>

    <div class="footer">
      شكراً لزيارتكم بازار كليوباترا · تاريخ الطباعة: ${escapeHtml(formatDateTime(new Date().toISOString()))}
    </div>
  </div>`;
}

export async function printSalesInvoice(invoice: Invoice): Promise<void> {
  const htmlBody = buildSalesInvoiceBody(invoice);
  await executeSmartPrint({
    title: `فاتورة مبيعات #${invoice.invoice_number} — بازار كليوباترا`,
    htmlBody,
    rawStyles: INVOICE_PRINT_STYLES,
    onDownloadPdf: () => downloadSalesInvoicePdf(invoice),
  });
}
