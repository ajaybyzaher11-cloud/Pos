import { jsPDF } from 'jspdf';
import { formatMoney } from '../api.ts';
import type { ProductAdmin, ProductSeller } from '../types.ts';
import { getActiveBazaarName } from './branding.ts';
import { getVisibleProductSku } from './barcode.ts';

export interface EncodedBarcode {
  bars: Array<{ x: number; w: number }>;
  totalWidth: number;
}

export async function downloadBarcodeLabelsPdf(options: {
  product: ProductAdmin | ProductSeller;
  barcodeValue: string;
  encoded: EncodedBarcode;
  copies: number;
  showPrice: boolean;
}): Promise<void> {
  const { product, barcodeValue, encoded, copies, showPrice } = options;
  if (typeof document !== 'undefined' && 'fonts' in document) {
    await document.fonts.ready;
  }

  const safeCopies = Math.max(1, Math.floor(copies));
  const PAGE_W = 1240;
  const PAGE_H = 1754;
  const MARGIN = 44;
  const COLS = 4;
  const ROWS = 8;
  const PER_PAGE = COLS * ROWS;
  const GAP_X = 16;
  const GAP_Y = 16;
  const CARD_W = (PAGE_W - MARGIN * 2 - GAP_X * (COLS - 1)) / COLS;
  const CARD_H = (PAGE_H - MARGIN * 2 - GAP_Y * (ROWS - 1)) / ROWS;

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const totalPages = Math.ceil(safeCopies / PER_PAGE);
  const categoryText = `${getActiveBazaarName()} · ${product.category || 'عام'}`;
  const skuText = getVisibleProductSku(product.sku, product.barcode) ?? '';
  const priceText = `أقل سعر: ${formatMoney(product.min_selling_price, 'ج.م')}`;

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx += 1) {
    const canvas = document.createElement('canvas');
    canvas.width = PAGE_W;
    canvas.height = PAGE_H;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);

    const startIdx = pageIdx * PER_PAGE;
    const endIdx = Math.min(safeCopies, startIdx + PER_PAGE);

    for (let i = startIdx; i < endIdx; i += 1) {
      const slot = i - startIdx;
      const row = Math.floor(slot / COLS);
      const col = slot % COLS;
      // Place RTL right-to-left nicely on page
      const x = PAGE_W - MARGIN - CARD_W - col * (CARD_W + GAP_X);
      const y = MARGIN + row * (CARD_H + GAP_Y);

      ctx.save();
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1.5;
      ctx.fillRect(x, y, CARD_W, CARD_H);
      ctx.strokeRect(x, y, CARD_W, CARD_H);

      // Bazaar + Category
      ctx.font = '600 13px "Cairo", "IBM Plex Sans Arabic", sans-serif';
      ctx.fillStyle = '#64748B';
      ctx.textAlign = 'center';
      ctx.direction = 'rtl';
      ctx.textBaseline = 'middle';
      ctx.fillText(categoryText, x + CARD_W / 2, y + 18, CARD_W - 18);

      // Product Name
      ctx.font = '700 16px "Cairo", "IBM Plex Sans Arabic", sans-serif';
      ctx.fillStyle = '#132238';
      ctx.fillText(product.name, x + CARD_W / 2, y + 42, CARD_W - 18);

      // Crisp Code128 Barcode Bars
      const barPadX = 16;
      const barAreaW = CARD_W - barPadX * 2;
      const barTop = y + 60;
      const barHeight = showPrice ? 66 : 80;
      const scaleX = barAreaW / Math.max(1, encoded.totalWidth);
      ctx.fillStyle = '#111827';
      for (const bar of encoded.bars) {
        const bx = x + barPadX + bar.x * scaleX;
        const bw = Math.max(1, bar.w * scaleX);
        ctx.fillRect(bx, barTop, bw, barHeight);
      }

      // Barcode Digits & SKU
      const codeY = barTop + barHeight + 17;
      ctx.font = '700 13px "IBM Plex Mono", monospace';
      ctx.fillStyle = '#334155';
      ctx.direction = 'ltr';
      if (skuText) {
        ctx.textAlign = 'left';
        ctx.fillText(barcodeValue, x + 12, codeY, CARD_W * 0.56);
        ctx.textAlign = 'right';
        ctx.fillText(skuText, x + CARD_W - 12, codeY, CARD_W * 0.38);
      } else {
        ctx.textAlign = 'center';
        ctx.fillText(barcodeValue, x + CARD_W / 2, codeY, CARD_W - 24);
      }

      // Optional Price
      if (showPrice) {
        ctx.direction = 'rtl';
        ctx.textAlign = 'center';
        ctx.font = '700 15px "Cairo", "IBM Plex Sans Arabic", sans-serif';
        ctx.fillStyle = '#132238';
        ctx.fillText(priceText, x + CARD_W / 2, y + CARD_H - 18, CARD_W - 18);
      }
      ctx.restore();
    }

    if (pageIdx > 0) pdf.addPage();
    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, 210, 297, undefined, 'FAST');
  }

  const safeSku = skuText.replace(/[^a-zA-Z0-9_-]/g, '');
  pdf.save(`barcode-${safeSku || product.id}-${safeCopies}.pdf`);
}
