import { jsPDF } from 'jspdf';
import { formatDateTime, formatMoney } from '../api.ts';
import type { Invoice } from '../types.ts';
import { getActiveBazaarName, getActiveInvoiceColors, getBrandFileSlug, hasArabicText } from './branding.ts';
import { executeSmartPrint } from './printSheet.ts';

export interface SalesInvoicePrintOptions {
  bazaarName?: string | null;
  language?: 'ar' | 'en';
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatDateTimeEn(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function translateStatusEn(status: string): string {
  if (status === 'مكتملة') return 'Completed';
  if (status === 'مرتجع جزئي') return 'Partial Return';
  if (status === 'مسترجعة بالكامل') return 'Fully Returned';
  return status;
}

function translateCurrencyNameEn(name: string): string {
  const trimmed = name.trim();
  if (trimmed === 'جنيه مصري') return 'EGP';
  if (trimmed === 'دولار' || trimmed === 'دولار أمريكي') return 'USD';
  if (trimmed === 'يورو') return 'EUR';
  return trimmed;
}

function translateCurrencySymbolEn(symbol: string): string {
  const trimmed = symbol.trim();
  if (trimmed === 'ج.م') return 'EGP';
  return trimmed;
}

function formatInvoiceMoney(amount: number, symbol: string, isEn: boolean): string {
  return formatMoney(amount, isEn ? translateCurrencySymbolEn(symbol) : symbol);
}

function getInvoicePrintStyles(isEn: boolean): string {
  const dir = isEn ? 'ltr' : 'rtl';
  const align = isEn ? 'left' : 'right';
  const colors = getActiveInvoiceColors();
  return `
    @page { margin: 10mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      font-family: 'Cairo', 'IBM Plex Sans Arabic', Tahoma, Arial, sans-serif;
      direction: ${dir};
      color: #132238;
      background: #ffffff;
      font-size: 12px;
      line-height: 1.55;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .receipt-wrap {
      width: 100%;
      max-width: 180mm;
      margin: 0 auto;
    }
    .header {
      background: ${colors.primary};
      color: ${colors.onPrimary};
      padding: 16px 20px;
      border-bottom: 4px solid ${colors.accent};
      border-radius: 8px;
      margin-bottom: 14px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
    }
    .header h1 { margin: 0 0 4px; font-size: 20px; font-weight: 800; color: ${colors.onPrimary}; }
    .header .sub { color: ${colors.accentLight}; font-size: 13px; font-weight: 700; }
    .header .badge {
      background: ${colors.badgeBg};
      border: 1px solid ${colors.accent};
      color: ${colors.onPrimary};
      padding: 6px 12px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 700;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .info-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 8px 16px;
      border: 1px solid #E5E1D8;
      background: ${colors.softBg};
      border-radius: 8px;
      padding: 12px 14px;
      margin-bottom: 14px;
      font-size: 12px;
    }
    .num { font-variant-numeric: tabular-nums; font-weight: 700; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 14px; font-size: 12px; }
    th, td { border: 1px solid #E5E1D8; padding: 8px 10px; text-align: ${align}; }
    th { background: ${colors.softBg}; font-weight: 700; color: ${colors.primary}; }
    .totals-box {
      border: 1px solid #E5E1D8;
      background: ${colors.softBg};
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
      color: ${colors.primary};
    }
    .amber { color: #B45309; }
    .green { color: #047857; }
    .return-note {
      border: 1px dashed ${colors.accent};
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
    @media print and (max-width: 90mm) {
      body { font-size: 10px; line-height: 1.4; }
      .header { flex-direction: column; align-items: stretch; padding: 10px; border-radius: 4px; }
      .header h1 { font-size: 15px; }
      .header .badge { text-align: center; }
      .info-grid { grid-template-columns: 1fr; padding: 8px; font-size: 10px; }
      table { font-size: 9.5px; }
      th, td { padding: 4px 5px; }
      .totals-box { padding: 8px 10px; }
      .total-row.final { font-size: 13px; }
    }
  `;
}

export async function downloadSalesInvoicePdf(
  invoice: Invoice,
  options?: SalesInvoicePrintOptions
): Promise<void> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    await document.fonts.ready;
  }

  const isEn = options?.language === 'en';
  const bazaarName = getActiveBazaarName(options?.bazaarName);
  const colors = getActiveInvoiceColors();
  const docDir: 'ltr' | 'rtl' = isEn ? 'ltr' : 'rtl';
  const defaultAlign: CanvasTextAlign = isEn ? 'left' : 'right';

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
    ctx.direction = docDir;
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
      direction?: CanvasDirection;
    } = {}
  ) => {
    const {
      size = 18,
      weight = '600',
      color = '#132238',
      align = defaultAlign,
      maxWidth,
      direction,
    } = opts;
    ctx.save();
    ctx.font = `${weight} ${size}px "Cairo", "IBM Plex Sans Arabic", sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.direction = direction ?? (hasArabicText(text) ? 'rtl' : 'ltr');
    if (maxWidth) {
      ctx.fillText(text, x, yPos, maxWidth);
    } else {
      ctx.fillText(text, x, yPos);
    }
    ctx.restore();
  };

  const drawBidiPair = (
    primaryText: string,
    secondaryText: string,
    anchorX: number,
    yPos: number,
    opts: {
      size: number;
      weight: string;
      color: string;
      maxWidth: number;
    }
  ) => {
    let fontSize = opts.size;
    const measureTotal = (s: number) => {
      ctx.font = `${opts.weight} ${s}px "Cairo", "IBM Plex Sans Arabic", sans-serif`;
      return {
        w1: ctx.measureText(primaryText).width,
        w2: ctx.measureText(secondaryText).width,
      };
    };

    let { w1, w2 } = measureTotal(fontSize);
    while (w1 + w2 > opts.maxWidth && fontSize > 18) {
      fontSize -= 1;
      ({ w1, w2 } = measureTotal(fontSize));
    }

    if (isEn) {
      drawText(primaryText, anchorX, yPos, {
        size: fontSize,
        weight: opts.weight,
        color: opts.color,
        align: 'left',
        direction: hasArabicText(primaryText) ? 'rtl' : 'ltr',
      });
      drawText(secondaryText, anchorX + w1, yPos, {
        size: fontSize,
        weight: opts.weight,
        color: opts.color,
        align: 'left',
        direction: 'ltr',
      });
    } else {
      drawText(primaryText, anchorX, yPos, {
        size: fontSize,
        weight: opts.weight,
        color: opts.color,
        align: 'right',
        direction: hasArabicText(primaryText) ? 'rtl' : 'ltr',
      });
      drawText(secondaryText, anchorX - w1, yPos, {
        size: fontSize,
        weight: opts.weight,
        color: opts.color,
        align: 'right',
        direction: 'rtl',
      });
    }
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

  const statusText = isEn ? translateStatusEn(invoice.status_label) : invoice.status_label;
  const currencyLabel = isEn ? translateCurrencyNameEn(invoice.currency_name) : invoice.currency_name;
  const dateLabel = isEn ? formatDateTimeEn(invoice.created_at) : formatDateTime(invoice.created_at);

  // Header Banner
  drawRect(MARGIN, y, CONTENT_W, 126, colors.primary);
  drawRect(MARGIN, y + 120, CONTENT_W, 6, colors.accent);

  if (isEn) {
    drawBidiPair(bazaarName, ' — Sales Invoice', MARGIN + 24, y + 38, {
      size: 30,
      weight: '700',
      color: colors.onPrimary,
      maxWidth: CONTENT_W - 250,
    });
    drawText(`Invoice Ref: #${invoice.invoice_number}`, MARGIN + 24, y + 80, {
      size: 20,
      weight: '700',
      color: colors.accentLight,
      align: 'left',
      direction: 'ltr',
    });
    const badgeX = PAGE_W - MARGIN - 22 - 185;
    drawRect(badgeX, y + 36, 185, 48, colors.badgeBg, colors.accent);
    drawText(statusText, badgeX + 92.5, y + 60, {
      size: 18,
      weight: '700',
      color: colors.onPrimary,
      align: 'center',
      maxWidth: 170,
      direction: 'ltr',
    });
  } else {
    drawBidiPair(bazaarName, ' — فاتورة مبيعات', PAGE_W - MARGIN - 24, y + 38, {
      size: 30,
      weight: '700',
      color: colors.onPrimary,
      maxWidth: CONTENT_W - 245,
    });
    drawText(`رقم الفاتورة المرجعي: #${invoice.invoice_number}`, PAGE_W - MARGIN - 24, y + 80, {
      size: 20,
      weight: '700',
      color: colors.accentLight,
      align: 'right',
      direction: 'rtl',
    });
    drawRect(MARGIN + 22, y + 36, 175, 48, colors.badgeBg, colors.accent);
    drawText(statusText, MARGIN + 22 + 87.5, y + 60, {
      size: 18,
      weight: '700',
      color: colors.onPrimary,
      align: 'center',
      maxWidth: 160,
      direction: 'rtl',
    });
  }
  y += 148;

  // Info Card
  drawRect(MARGIN, y, CONTENT_W, 96, colors.softBg, '#E5E1D8');
  if (isEn) {
    drawText(`Sale Date: ${dateLabel}`, MARGIN + 20, y + 30, {
      size: 17,
      align: 'left',
      maxWidth: CONTENT_W / 2 - 30,
      direction: 'ltr',
    });
    drawBidiPair('Seller: ', invoice.seller_name, PAGE_W / 2 + 12, y + 30, {
      size: 17,
      weight: '600',
      color: '#132238',
      maxWidth: CONTENT_W / 2 - 32,
    });
    drawBidiPair('Currency: ', currencyLabel, MARGIN + 20, y + 66, {
      size: 17,
      weight: '600',
      color: '#132238',
      maxWidth: CONTENT_W / 2 - 30,
    });
    drawText(`Total Net Pieces: ${netPieces} ${netPieces === 1 ? 'pc' : 'pcs'}`, PAGE_W / 2 + 12, y + 66, {
      size: 17,
      align: 'left',
      maxWidth: CONTENT_W / 2 - 32,
      direction: 'ltr',
    });
  } else {
    drawText(`تاريخ البيع: ${dateLabel}`, PAGE_W - MARGIN - 20, y + 30, {
      size: 17,
      maxWidth: CONTENT_W / 2 - 30,
    });
    drawText(`اسم البائع: ${invoice.seller_name}`, PAGE_W / 2 - 20, y + 30, {
      size: 17,
      maxWidth: CONTENT_W / 2 - 30,
    });
    drawText(`عملة الفاتورة: ${currencyLabel}`, PAGE_W - MARGIN - 20, y + 66, {
      size: 17,
      maxWidth: CONTENT_W / 2 - 30,
    });
    drawText(`إجمالي القطع الصافية: ${netPieces} قطعة`, PAGE_W / 2 - 20, y + 66, {
      size: 17,
      maxWidth: CONTENT_W / 2 - 30,
    });
  }
  y += 118;

  // Items Table
  const cols = isEn
    ? hasReturns
      ? [
          { label: 'Item', w: 400 },
          { label: 'Qty', w: 110 },
          { label: 'Returned', w: 110 },
          { label: 'Net', w: 110 },
          { label: 'Unit Price', w: 190 },
          { label: 'Total', w: 200 },
        ]
      : [
          { label: 'Item', w: 510 },
          { label: 'Qty', w: 140 },
          { label: 'Unit Price', w: 230 },
          { label: 'Total', w: 240 },
        ]
    : hasReturns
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
    if (isEn) {
      let lx = MARGIN;
      for (const col of cols) {
        drawText(col.label, lx + 14, y + 22, { size: 17, weight: '700', align: 'left', direction: 'ltr' });
        lx += col.w;
      }
    } else {
      let rx = PAGE_W - MARGIN;
      for (const col of cols) {
        drawText(col.label, rx - 14, y + 22, { size: 17, weight: '700', align: 'right', direction: 'rtl' });
        rx -= col.w;
      }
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
          formatInvoiceMoney(item.unit_sell_price, item.currency_symbol, isEn),
          formatInvoiceMoney(lineTotal, item.currency_symbol, isEn),
        ]
      : [
          item.product_name_snapshot,
          String(item.quantity),
          formatInvoiceMoney(item.unit_sell_price, item.currency_symbol, isEn),
          formatInvoiceMoney(lineTotal, item.currency_symbol, isEn),
        ];

    if (isEn) {
      let lx = MARGIN;
      cells.forEach((val, idx) => {
        const isLast = idx === cells.length - 1;
        const isReturnedCol = hasReturns && idx === 2;
        drawText(val, lx + 14, y + 22, {
          size: 16,
          weight: idx === 0 || isLast ? '700' : '500',
          color: isReturnedCol && item.returned_quantity > 0 ? '#B45309' : '#132238',
          align: 'left',
          maxWidth: cols[idx].w - 22,
          direction: hasArabicText(val) ? 'rtl' : 'ltr',
        });
        lx += cols[idx].w;
      });
    } else {
      let rx = PAGE_W - MARGIN;
      cells.forEach((val, idx) => {
        const isLast = idx === cells.length - 1;
        const isReturnedCol = hasReturns && idx === 2;
        drawText(val, rx - 14, y + 22, {
          size: 16,
          weight: idx === 0 || isLast ? '700' : '500',
          color: isReturnedCol && item.returned_quantity > 0 ? '#B45309' : '#132238',
          align: 'right',
          maxWidth: cols[idx].w - 22,
          direction: hasArabicText(val) ? 'rtl' : 'ltr',
        });
        rx -= cols[idx].w;
      });
    }
    y += 44;
  }

  y += 18;
  ensureSpace(hasReturns ? 120 : 80);

  if (hasReturns) {
    drawRect(MARGIN, y, CONTENT_W, 44, '#FAF8F3', '#E5E1D8');
    if (isEn) {
      drawText('Subtotal Before Returns:', MARGIN + 16, y + 22, { size: 17, align: 'left', direction: 'ltr' });
      drawText(formatInvoiceMoney(invoice.gross_total, invoice.currency_symbol, true), PAGE_W - MARGIN - 16, y + 22, {
        size: 18,
        weight: '700',
        align: 'right',
        direction: 'ltr',
      });
    } else {
      drawText('إجمالي الفاتورة قبل المرتجع:', PAGE_W - MARGIN - 16, y + 22, { size: 17 });
      drawText(formatInvoiceMoney(invoice.gross_total, invoice.currency_symbol, false), MARGIN + 16, y + 22, {
        size: 18,
        weight: '700',
        align: 'left',
      });
    }
    y += 44;
  }

  drawRect(MARGIN, y, CONTENT_W, 56, '#ECFDF5', '#A7F3D0');
  if (isEn) {
    drawText(`Net Total (${currencyLabel}):`, MARGIN + 16, y + 28, {
      size: 21,
      weight: '700',
      color: '#132238',
      align: 'left',
      direction: 'ltr',
    });
    drawText(formatInvoiceMoney(invoice.net_total, invoice.currency_symbol, true), PAGE_W - MARGIN - 16, y + 28, {
      size: 24,
      weight: '700',
      color: '#047857',
      align: 'right',
      direction: 'ltr',
    });
  } else {
    drawText(`الإجمالي الصافي (${currencyLabel}):`, PAGE_W - MARGIN - 16, y + 28, {
      size: 21,
      weight: '700',
      color: '#132238',
    });
    drawText(formatInvoiceMoney(invoice.net_total, invoice.currency_symbol, false), MARGIN + 16, y + 28, {
      size: 24,
      weight: '700',
      color: '#047857',
      align: 'left',
    });
  }
  y += 74;

  ensureSpace(64);
  drawRect(MARGIN, y, CONTENT_W, 50, '#FFFDF8', colors.accent);
  drawText(
    isEn
      ? `Please keep this invoice and present its reference number (#${invoice.invoice_number}) for review or returns.`
      : `يُرجى الاحتفاظ بهذه الفاتورة وإبراز رقمها المرجعي (#${invoice.invoice_number}) عند طلب المراجعة أو الاسترجاع.`,
    PAGE_W / 2,
    y + 25,
    {
      size: 15,
      weight: '600',
      color: '#475569',
      align: 'center',
      maxWidth: CONTENT_W - 24,
      direction: docDir,
    }
  );

  const printedNow = isEn ? formatDateTimeEn(new Date().toISOString()) : formatDateTime(new Date().toISOString());
  const footerPre = isEn ? 'Thank you for visiting ' : 'شكراً لزيارتكم ';
  const footerSuf = isEn ? ` · Printed: ${printedNow}` : ` · تاريخ الطباعة: ${printedNow}`;

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
  pages.forEach((canvas, idx) => {
    const pCtx = canvas.getContext('2d')!;
    pCtx.save();
    pCtx.font = '600 14px "Cairo", "IBM Plex Sans Arabic", sans-serif';
    pCtx.fillStyle = '#64748B';
    pCtx.textBaseline = 'middle';

    const wPre = pCtx.measureText(footerPre).width;
    const wName = pCtx.measureText(bazaarName).width;
    const wSuf = pCtx.measureText(footerSuf).width;
    const totalW = wPre + wName + wSuf;

    if (isEn) {
      const startX = PAGE_W / 2 - totalW / 2;
      pCtx.textAlign = 'left';
      pCtx.direction = 'ltr';
      pCtx.fillText(footerPre, startX, PAGE_H - 40);
      pCtx.direction = hasArabicText(bazaarName) ? 'rtl' : 'ltr';
      pCtx.fillText(bazaarName, startX + wPre, PAGE_H - 40);
      pCtx.direction = 'ltr';
      pCtx.fillText(footerSuf, startX + wPre + wName, PAGE_H - 40);
    } else {
      const rightX = PAGE_W / 2 + totalW / 2;
      pCtx.textAlign = 'right';
      pCtx.direction = 'rtl';
      pCtx.fillText(footerPre, rightX, PAGE_H - 40);
      pCtx.direction = hasArabicText(bazaarName) ? 'rtl' : 'ltr';
      pCtx.fillText(bazaarName, rightX - wPre, PAGE_H - 40);
      pCtx.direction = 'rtl';
      pCtx.fillText(footerSuf, rightX - wPre - wName, PAGE_H - 40);
    }
    pCtx.restore();

    if (idx > 0) pdf.addPage();
    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, 210, 297, undefined, 'FAST');
  });

  pdf.save(`${getBrandFileSlug(bazaarName)}-invoice-${invoice.invoice_number}.pdf`);
}

function buildSalesInvoiceBody(invoice: Invoice, options?: SalesInvoicePrintOptions): string {
  const isEn = options?.language === 'en';
  const bazaarName = getActiveBazaarName(options?.bazaarName);
  const safeBazaar = `<bdi>${escapeHtml(bazaarName)}</bdi>`;

  const hasReturns = invoice.items.some((i) => i.returned_quantity > 0);
  const netPieces = invoice.items.reduce((acc, i) => acc + Math.max(0, i.quantity - i.returned_quantity), 0);

  const statusText = isEn ? translateStatusEn(invoice.status_label) : invoice.status_label;
  const currencyLabel = isEn ? translateCurrencyNameEn(invoice.currency_name) : invoice.currency_name;
  const dateLabel = isEn ? formatDateTimeEn(invoice.created_at) : formatDateTime(invoice.created_at);
  const printedNow = isEn ? formatDateTimeEn(new Date().toISOString()) : formatDateTime(new Date().toISOString());

  const rowsHtml = invoice.items
    .map((item) => {
      const activeQty = Math.max(0, item.quantity - item.returned_quantity);
      const lineTotal = activeQty * item.unit_sell_price;
      return `<tr>
        <td><strong><bdi>${escapeHtml(item.product_name_snapshot)}</bdi></strong></td>
        <td class="num">${item.quantity}</td>
        ${hasReturns ? `<td class="num amber">${item.returned_quantity}</td><td class="num">${activeQty}</td>` : ''}
        <td class="num">${escapeHtml(formatInvoiceMoney(item.unit_sell_price, item.currency_symbol, isEn))}</td>
        <td class="num">${escapeHtml(formatInvoiceMoney(lineTotal, item.currency_symbol, isEn))}</td>
      </tr>`;
    })
    .join('');

  if (isEn) {
    return `<div class="receipt-wrap" dir="ltr">
      <div class="header">
        <div>
          <h1>${safeBazaar} — Sales Invoice</h1>
          <div class="sub">Invoice Ref: <span class="num">#${invoice.invoice_number}</span></div>
        </div>
        <div class="badge">${escapeHtml(statusText)}</div>
      </div>

      <div class="info-grid">
        <div><strong>Sale Date &amp; Time:</strong> <span class="num">${escapeHtml(dateLabel)}</span></div>
        <div><strong>Seller:</strong> <bdi>${escapeHtml(invoice.seller_name)}</bdi></div>
        <div><strong>Currency:</strong> <bdi>${escapeHtml(currencyLabel)}</bdi></div>
        <div><strong>Total Net Pieces:</strong> <span class="num">${netPieces} ${netPieces === 1 ? 'pc' : 'pcs'}</span></div>
      </div>

      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th>Qty</th>
            ${hasReturns ? '<th>Returned</th><th>Net</th>' : ''}
            <th>Unit Price</th>
            <th>Total</th>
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
                <span>Subtotal Before Returns:</span>
                <span class="num">${escapeHtml(formatInvoiceMoney(invoice.gross_total, invoice.currency_symbol, true))}</span>
              </div>`
            : ''
        }
        <div class="total-row final">
          <span>Net Total (<bdi>${escapeHtml(currencyLabel)}</bdi>):</span>
          <span class="num green">${escapeHtml(formatInvoiceMoney(invoice.net_total, invoice.currency_symbol, true))}</span>
        </div>
      </div>

      <div class="return-note">
        Please keep this invoice and present its reference number (<strong class="num">#${invoice.invoice_number}</strong>) for review or returns.
      </div>

      <div class="footer">
        Thank you for visiting ${safeBazaar} · Printed: ${escapeHtml(printedNow)}
      </div>
    </div>`;
  }

  return `<div class="receipt-wrap" dir="rtl">
    <div class="header">
      <div>
        <h1>${safeBazaar} — فاتورة مبيعات</h1>
        <div class="sub">رقم الفاتورة المرجعي: <span class="num">#${invoice.invoice_number}</span></div>
      </div>
      <div class="badge">${escapeHtml(statusText)}</div>
    </div>

    <div class="info-grid">
      <div><strong>تاريخ ووقت البيع:</strong> <span class="num">${escapeHtml(dateLabel)}</span></div>
      <div><strong>اسم البائع:</strong> <bdi>${escapeHtml(invoice.seller_name)}</bdi></div>
      <div><strong>عملة الفاتورة:</strong> <bdi>${escapeHtml(currencyLabel)}</bdi></div>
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
              <span class="num">${escapeHtml(formatInvoiceMoney(invoice.gross_total, invoice.currency_symbol, false))}</span>
            </div>`
          : ''
      }
      <div class="total-row final">
        <span>الإجمالي الصافي (<bdi>${escapeHtml(currencyLabel)}</bdi>):</span>
        <span class="num green">${escapeHtml(formatInvoiceMoney(invoice.net_total, invoice.currency_symbol, false))}</span>
      </div>
    </div>

    <div class="return-note">
      يُرجى الاحتفاظ بهذه الفاتورة وإبراز رقمها المرجعي (<strong class="num">#${invoice.invoice_number}</strong>) عند طلب المراجعة أو الاسترجاع.
    </div>

    <div class="footer">
      شكراً لزيارتكم ${safeBazaar} · تاريخ الطباعة: ${escapeHtml(printedNow)}
    </div>
  </div>`;
}

export async function printSalesInvoice(
  invoice: Invoice,
  options?: SalesInvoicePrintOptions
): Promise<void> {
  const isEn = options?.language === 'en';
  const bazaarName = getActiveBazaarName(options?.bazaarName);
  const htmlBody = buildSalesInvoiceBody(invoice, options);
  await executeSmartPrint({
    title: isEn
      ? `Sales Invoice #${invoice.invoice_number} — ${bazaarName}`
      : `فاتورة مبيعات #${invoice.invoice_number} — ${bazaarName}`,
    htmlBody,
    rawStyles: getInvoicePrintStyles(isEn),
    dir: isEn ? 'ltr' : 'rtl',
    onDownloadPdf: () => downloadSalesInvoicePdf(invoice, options),
  });
}
