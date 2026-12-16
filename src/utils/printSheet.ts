import { getActiveThemeColors, getContrastTextColor } from './branding.ts';

export function isMobileOrEmbedded(): boolean {
  if (typeof window === 'undefined') return false;
  const isMobileUa =
    typeof navigator !== 'undefined' &&
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
  let isEmbedded = false;
  try {
    isEmbedded = window.self !== window.top;
  } catch {
    isEmbedded = true;
  }
  return isMobileUa || isEmbedded;
}

function stripOuterStyleTags(rawStyles: string): string {
  return rawStyles.replace(/<\/?style[^>]*>/gi, '');
}

function scopePreviewStyles(rawStyles: string): string {
  const clean = stripOuterStyleTags(rawStyles)
    .replace(/@page\s*\{[^}]*\}/gi, '')
    .replace(/\bbody\b/g, '.cb-preview-doc');
  return clean;
}

export function runTopLevelPrint(htmlBody: string, rawStyles: string, dir: 'rtl' | 'ltr' = 'rtl'): void {
  const existing = document.getElementById('cb-print-sheet');
  if (existing) existing.remove();

  const sheet = document.createElement('div');
  sheet.id = 'cb-print-sheet';
  sheet.dir = dir;

  const styleEl = document.createElement('style');
  styleEl.textContent = stripOuterStyleTags(rawStyles).replace(/\bbody\b/g, '#cb-print-sheet');
  sheet.appendChild(styleEl);

  const content = document.createElement('div');
  content.innerHTML = htmlBody;
  sheet.appendChild(content);

  document.body.appendChild(sheet);

  const cleanup = () => {
    const el = document.getElementById('cb-print-sheet');
    if (el) el.remove();
  };

  window.addEventListener('afterprint', cleanup, { once: true });
  setTimeout(cleanup, 60000);

  window.focus();
  window.print();
}

export function showPrintPreviewOverlay(options: {
  title: string;
  htmlBody: string;
  rawStyles: string;
  dir?: 'rtl' | 'ltr';
  autoSavedPdf?: boolean;
  onDownloadPdf?: () => Promise<void>;
}): void {
  const existing = document.getElementById('cb-print-preview-overlay');
  if (existing) existing.remove();

  const theme = getActiveThemeColors();
  const primary = theme.theme_primary_color;
  const accent = theme.theme_accent_color;
  const bg = theme.theme_bg_color;
  const onPrimary = getContrastTextColor(primary, '#132238');
  const onAccent = getContrastTextColor(accent, '#132238');

  const overlay = document.createElement('div');
  overlay.id = 'cb-print-preview-overlay';
  overlay.dir = 'rtl';
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:95;background:rgba(15,23,42,0.65);display:flex;align-items:center;justify-content:center;padding:12px;';

  const card = document.createElement('div');
  card.style.cssText =
    'width:100%;max-width:780px;max-height:90dvh;background:#ffffff;border-radius:16px;border:1px solid #E5E1D8;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 48px rgba(0,0,0,0.28);';

  const header = document.createElement('div');
  header.style.cssText =
    `background:${primary};color:${onPrimary};padding:12px 16px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;flex-shrink:0;`;

  const titleEl = document.createElement('div');
  titleEl.style.cssText = `font-size:14px;font-weight:700;color:${onPrimary};`;
  titleEl.textContent = options.title;

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;';

  if (options.onDownloadPdf) {
    const pdfBtn = document.createElement('button');
    pdfBtn.type = 'button';
    pdfBtn.textContent = 'حفظ / طباعة PDF';
    pdfBtn.style.cssText =
      `background:${accent};color:${onAccent};border:none;border-radius:8px;padding:7px 14px;font-size:12px;font-weight:700;cursor:pointer;`;
    pdfBtn.onclick = () => {
      pdfBtn.disabled = true;
      pdfBtn.textContent = 'جاري التحميل...';
      void options.onDownloadPdf!().finally(() => {
        pdfBtn.disabled = false;
        pdfBtn.textContent = 'حفظ / طباعة PDF';
      });
    };
    actions.appendChild(pdfBtn);
  }

  const nativePrintBtn = document.createElement('button');
  nativePrintBtn.type = 'button';
  nativePrintBtn.textContent = 'طباعة المتصفح';
  nativePrintBtn.style.cssText =
    `background:#ffffff;color:${primary};border:1px solid #E5E1D8;border-radius:8px;padding:7px 14px;font-size:12px;font-weight:700;cursor:pointer;`;
  nativePrintBtn.onclick = () => {
    runTopLevelPrint(options.htmlBody, options.rawStyles, options.dir ?? 'rtl');
  };
  actions.appendChild(nativePrintBtn);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = 'إغلاق';
  closeBtn.style.cssText =
    `background:rgba(255,255,255,0.14);color:${onPrimary};border:1px solid rgba(255,255,255,0.28);border-radius:8px;padding:7px 12px;font-size:12px;font-weight:600;cursor:pointer;`;
  closeBtn.onclick = () => overlay.remove();
  actions.appendChild(closeBtn);

  header.appendChild(titleEl);
  header.appendChild(actions);
  card.appendChild(header);

  if (options.autoSavedPdf) {
    const notice = document.createElement('div');
    notice.style.cssText =
      'background:#ECFDF5;color:#065F46;border-bottom:1px solid #A7F3D0;padding:8px 16px;font-size:12px;font-weight:600;flex-shrink:0;';
    notice.textContent =
      'تم تنزيل ملف PDF للطباعة بنجاح — افتحه لطباعته مباشرة من الهاتف أو اضغط "طباعة المتصفح".';
    card.appendChild(notice);
  }

  const bodyWrap = document.createElement('div');
  bodyWrap.style.cssText = `flex:1;overflow:auto;padding:16px;background:${bg};`;

  const docBox = document.createElement('div');
  docBox.className = 'cb-preview-doc';
  docBox.dir = options.dir ?? 'rtl';
  docBox.style.cssText =
    'background:#ffffff;border:1px solid #E5E1D8;border-radius:10px;padding:16px;max-width:740px;margin:0 auto;';

  const scopedStyle = document.createElement('style');
  scopedStyle.textContent = scopePreviewStyles(options.rawStyles);
  docBox.appendChild(scopedStyle);

  const innerContent = document.createElement('div');
  innerContent.innerHTML = options.htmlBody;
  docBox.appendChild(innerContent);

  bodyWrap.appendChild(docBox);
  card.appendChild(bodyWrap);
  overlay.appendChild(card);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });

  document.body.appendChild(overlay);
}

export async function executeSmartPrint(options: {
  title: string;
  htmlBody: string;
  rawStyles: string;
  dir?: 'rtl' | 'ltr';
  onDownloadPdf?: () => Promise<void>;
}): Promise<void> {
  const docDir = options.dir ?? 'rtl';
  if (!isMobileOrEmbedded()) {
    try {
      runTopLevelPrint(options.htmlBody, options.rawStyles, docDir);
      return;
    } catch {
      // fall through to preview + PDF below
    }
  }

  let autoSavedPdf = false;
  if (options.onDownloadPdf) {
    try {
      await options.onDownloadPdf();
      autoSavedPdf = true;
    } catch {
      autoSavedPdf = false;
    }
  }

  showPrintPreviewOverlay({
    title: options.title,
    htmlBody: options.htmlBody,
    rawStyles: options.rawStyles,
    dir: docDir,
    autoSavedPdf,
    onDownloadPdf: options.onDownloadPdf,
  });
}
