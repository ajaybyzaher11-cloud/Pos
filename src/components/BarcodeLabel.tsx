import React, { useEffect, useMemo, useState } from 'react';
import { FileDown, Printer, X } from 'lucide-react';
import { formatMoney } from '../api.ts';
import { downloadBarcodeLabelsPdf } from '../utils/barcodePdf.ts';
import { getActiveBazaarName } from '../utils/branding.ts';
import { executeSmartPrint } from '../utils/printSheet.ts';
import { getVisibleProductSku } from '../utils/barcode.ts';
import type { ProductAdmin, ProductSeller } from '../types.ts';

// Standard Code-128 bar/space widths (indices 0..106)
const CODE128_PATTERNS: string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

function encodeCode128B(value: string): { bars: Array<{ x: number; w: number }>; totalWidth: number } {
  const clean = (value || '200000000001').replace(/[^\x20-\x7E]/g, '');
  const codes: number[] = [104]; // Start Code B
  let checksum = 104;

  for (let i = 0; i < clean.length; i++) {
    const code = clean.charCodeAt(i) - 32;
    codes.push(code);
    checksum += (i + 1) * code;
  }
  codes.push(checksum % 103);
  codes.push(106); // Stop

  const quiet = 10;
  let x = quiet;
  const bars: Array<{ x: number; w: number }> = [];

  for (const c of codes) {
    const pattern = CODE128_PATTERNS[c] ?? '';
    for (let i = 0; i < pattern.length; i++) {
      const width = Number(pattern[i]);
      if (i % 2 === 0) {
        bars.push({ x, w: width });
      }
      x += width;
    }
  }

  return { bars, totalWidth: x + quiet };
}

export const BarcodeSvg: React.FC<{
  value: string;
  height?: number;
  className?: string;
}> = ({ value, height = 52, className = 'w-full max-w-[240px] h-auto' }) => {
  const { bars, totalWidth } = useMemo(() => encodeCode128B(value), [value]);
  return (
    <svg
      viewBox={`0 0 ${totalWidth} ${height}`}
      className={className}
      role="img"
      aria-label={`باركود ${value}`}
      shapeRendering="crispEdges"
    >
      <rect x={0} y={0} width={totalWidth} height={height} fill="#FFFFFF" />
      {bars.map((b, idx) => (
        <rect key={idx} x={b.x} y={2} width={b.w} height={height - 4} fill="#111827" />
      ))}
    </svg>
  );
};

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function normalizeDigits(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

interface BarcodePrintModalProps {
  product: ProductAdmin | ProductSeller | null;
  onClose: () => void;
}

export const BarcodePrintModal: React.FC<BarcodePrintModalProps> = ({ product, onClose }) => {
  const [copiesInput, setCopiesInput] = useState<string>('1');
  const [showPrice, setShowPrice] = useState<boolean>(true);
  const [printError, setPrintError] = useState<string | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  useEffect(() => {
    setCopiesInput('1');
    setPrintError(null);
    setDownloadingPdf(false);
  }, [product?.id]);

  const safeCopies = useMemo(() => {
    const parsed = parseInt(copiesInput, 10);
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
  }, [copiesInput]);

  const barcodeValue = useMemo(() => {
    if (!product) return '';
    return product.barcode?.trim() || `200000${String(product.id).padStart(6, '0')}`;
  }, [product]);

  const encoded = useMemo(() => encodeCode128B(barcodeValue), [barcodeValue]);

  if (!product) return null;

  const stockCount = typeof product.stock_quantity === 'number' && product.stock_quantity > 0 ? product.stock_quantity : null;
  const quickPresets = [10, 30, 50, 100, 200];

  const handleCopiesChange = (raw: string) => {
    const cleaned = normalizeDigits(raw).replace(/\D/g, '');
    setCopiesInput(cleaned);
  };

  const handleCopiesBlur = () => {
    if (!copiesInput || safeCopies < 1) {
      setCopiesInput('1');
    } else {
      setCopiesInput(String(safeCopies));
    }
  };

  const handleDownloadPdf = async () => {
    setPrintError(null);
    const targetCopies = safeCopies;
    if (copiesInput !== String(targetCopies)) {
      setCopiesInput(String(targetCopies));
    }
    setDownloadingPdf(true);
    try {
      await downloadBarcodeLabelsPdf({
        product,
        barcodeValue,
        encoded,
        copies: targetCopies,
        showPrice,
      });
    } catch (err) {
      setPrintError(err instanceof Error ? err.message : 'تعذر تحميل ملف PDF لملصقات الباركود.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handlePrint = () => {
    setPrintError(null);
    const targetCopies = safeCopies;
    if (copiesInput !== String(targetCopies)) {
      setCopiesInput(String(targetCopies));
    }

    const svgRects = encoded.bars
      .map((b) => `<rect x="${b.x}" y="2" width="${b.w}" height="46" />`)
      .join('');
    const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${encoded.totalWidth} 50" style="width:100%;height:42px;display:block;background:#fff;" shape-rendering="crispEdges"><g fill="#111827">${svgRects}</g></svg>`;

    const bazaarName = getActiveBazaarName();
    const safeBazaar = escapeHtml(bazaarName);
    const safeName = escapeHtml(product.name);
    const safeCat = escapeHtml(product.category || 'عام');
    const visibleSku = getVisibleProductSku(product.sku, product.barcode);
    const safeSku = visibleSku ? escapeHtml(visibleSku) : '';
    const safeBarcode = escapeHtml(barcodeValue);
    const priceText = escapeHtml(formatMoney(product.min_selling_price, 'ج.م'));

    const singleLabelHtml = `
      <div class="label-card">
        <div class="bazaar"><bdi>${safeBazaar}</bdi> · ${safeCat}</div>
        <div class="title">${safeName}</div>
        <div class="barcode-wrap">${svgMarkup}</div>
        <div class="code-row" style="justify-content:${safeSku ? 'space-between' : 'center'};">
          <span>${safeBarcode}</span>
          ${safeSku ? `<span>${safeSku}</span>` : ''}
        </div>
        ${showPrice ? `<div class="price">أقل سعر: ${priceText}</div>` : ''}
      </div>`;

    const labelsHtml = singleLabelHtml.repeat(targetCopies);

    const rawStyles = `
      @page { size: A4 portrait; margin: 8mm; }
      * { box-sizing: border-box; }
      body {
        font-family: 'Cairo', 'IBM Plex Sans Arabic', Arial, Tahoma, sans-serif;
        margin: 0;
        color: #132238;
        background: #fff;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      .grid {
        display: flex;
        flex-wrap: wrap;
        gap: 3mm;
        align-items: flex-start;
      }
      .label-card {
        width: calc((100% - 9mm) / 4);
        border: 1px dashed #cbd5e1;
        border-radius: 5px;
        padding: 6px 7px;
        text-align: center;
        break-inside: avoid;
        page-break-inside: avoid;
        background: #fff;
        overflow: hidden;
      }
      .bazaar {
        font-size: 9px;
        color: #64748b;
        margin-bottom: 2px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .title {
        font-size: 11px;
        font-weight: 700;
        color: #132238;
        margin-bottom: 3px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .barcode-wrap { margin: 2px auto; background: #fff; }
      .code-row {
        display: flex;
        justify-content: space-between;
        gap: 4px;
        font-family: monospace;
        font-size: 9px;
        font-weight: bold;
        color: #334155;
        margin-top: 2px;
      }
      .price {
        margin-top: 2px;
        font-size: 10px;
        font-weight: 700;
        color: #132238;
      }
      @media print {
        .label-card { border: 1px solid #cbd5e1; }
      }
    `;

    void executeSmartPrint({
      title: `باركود ${product.name} (${targetCopies} ملصق)`,
      htmlBody: `<div class="grid">${labelsHtml}</div>`,
      rawStyles,
      onDownloadPdf: () =>
        downloadBarcodeLabelsPdf({
          product,
          barcodeValue,
          encoded,
          copies: targetCopies,
          showPrice,
        }),
    }).catch((err) => {
      setPrintError(err instanceof Error ? err.message : 'تعذر فتح نافذة الطباعة.');
    });
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-xl border border-[#E5E1D8] overflow-hidden max-h-[92dvh] flex flex-col my-auto">
        <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-[#E5E1D8] shrink-0">
          <div className="flex items-center gap-2">
            <Printer className="w-4 h-4 text-[#C89B3C]" />
            <h3 className="text-base font-bold text-[#132238]">باركود الصنف والطباعة</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4">
          <div className="border border-dashed border-[#C89B3C] rounded-xl p-4 bg-[#FAF8F3] text-center space-y-1.5">
            <div className="text-[11px] text-slate-500">{getActiveBazaarName()} · {product.category || 'عام'}</div>
            <div className="text-sm font-bold text-[#132238]">{product.name}</div>
            <div className="bg-white border border-[#E5E1D8] rounded-lg px-3 py-2 flex flex-col items-center">
              <BarcodeSvg value={barcodeValue} />
              {(() => {
                const visibleSku = getVisibleProductSku(product.sku, product.barcode);
                return (
                  <div
                    className={`w-full flex items-center text-[11px] font-mono-num font-bold text-slate-700 mt-1 ${
                      visibleSku ? 'justify-between' : 'justify-center'
                    }`}
                  >
                    <span dir="ltr">{barcodeValue}</span>
                    {visibleSku && <span>{visibleSku}</span>}
                  </div>
                );
              })()}
            </div>
            {showPrice && (
              <div className="text-xs font-bold text-[#132238] font-mono-num pt-0.5">
                الحد الأدنى: {formatMoney(product.min_selling_price, 'ج.م')}
              </div>
            )}
          </div>

          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-3 items-center">
              <div>
                <label className="block text-xs font-semibold text-[#132238] mb-1">
                  عدد ملصقات الطباعة
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={copiesInput}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => handleCopiesChange(e.target.value)}
                  onBlur={handleCopiesBlur}
                  placeholder="مثال: 30 أو 100"
                  className="w-full px-3 py-2 border border-[#D8D3C8] rounded-lg text-sm font-mono-num focus:outline-none focus:border-[#132238]"
                />
              </div>
              <label className="flex items-center gap-2 text-xs font-semibold text-[#132238] cursor-pointer pt-5">
                <input
                  type="checkbox"
                  checked={showPrice}
                  onChange={(e) => setShowPrice(e.target.checked)}
                  className="w-4 h-4 rounded border-[#D8D3C8]"
                />
                إظهار السعر على الملصق
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {quickPresets.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setCopiesInput(String(preset))}
                  className={`px-2.5 py-1 rounded-md text-xs font-mono-num font-semibold border transition-colors cursor-pointer ${
                    safeCopies === preset
                      ? 'bg-[#132238] text-white border-[#132238]'
                      : 'bg-[#FAF8F3] text-[#132238] border-[#E5E1D8] hover:border-[#132238]'
                  }`}
                >
                  {preset}
                </button>
              ))}
              {stockCount !== null && (
                <button
                  type="button"
                  onClick={() => setCopiesInput(String(stockCount))}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors cursor-pointer ${
                    safeCopies === stockCount
                      ? 'bg-[#C89B3C] text-white border-[#C89B3C]'
                      : 'bg-amber-50 text-[#132238] border-amber-300 hover:border-[#C89B3C]'
                  }`}
                >
                  كل المخزون ({stockCount})
                </button>
              )}
            </div>

            <div className="text-[11px] text-slate-500">
              يمكنك كتابة أي عدد تريده بدون حد أقصى بنفس كود الصنف (مثلاً عدد القطع المعروضة على الرف).
            </div>
          </div>

          {printError && (
            <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{printError}</div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#F0EDE6]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-[#D8D3C8] rounded-lg text-xs font-semibold text-slate-700 cursor-pointer"
            >
              إغلاق
            </button>
            <button
              type="button"
              disabled={downloadingPdf}
              onClick={() => void handleDownloadPdf()}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#FAF8F3] border border-[#C89B3C] hover:bg-amber-50 text-[#132238] text-xs font-bold rounded-lg cursor-pointer disabled:opacity-50"
            >
              <FileDown className="w-4 h-4 text-[#9A7222]" />
              {downloadingPdf ? 'جاري التجهيز...' : `تحميل PDF (${safeCopies})`}
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-5 py-2 bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold rounded-lg cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              طباعة الملصقات ({safeCopies})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
