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

let activePrintCleanupTimer: number | null = null;

function splitPageRulesAndBodyStyles(rawStyles: string): {
  pageRules: string;
  bodyStyles: string;
} {
  const clean = stripOuterStyleTags(rawStyles);
  const pageRules: string[] = [];
  const bodyStyles = clean.replace(/@page\b[^{]*\{[^}]*\}/gi, (match) => {
    pageRules.push(match);
    return '';
  });
  return {
    pageRules: pageRules.join('\n'),
    bodyStyles: bodyStyles.replace(/\bbody\b/g, '#cb-print-sheet'),
  };
}

function clearExistingPrintSheet(): void {
  if (activePrintCleanupTimer !== null) {
    window.clearTimeout(activePrintCleanupTimer);
    activePrintCleanupTimer = null;
  }
  document.body.removeAttribute('data-cb-printing');
  const existing = document.getElementById('cb-print-sheet');
  if (existing) existing.remove();
}

export function runTopLevelPrint(htmlBody: string, rawStyles: string, dir: 'rtl' | 'ltr' = 'rtl'): void {
  if (typeof window === 'undefined' || typeof window.print !== 'function') {
    throw new Error('الطباعة المباشرة غير مدعومة في هذا المتصفح.');
  }

  clearExistingPrintSheet();

  const sheet = document.createElement('div');
  sheet.id = 'cb-print-sheet';
  sheet.dir = dir;

  const { pageRules, bodyStyles } = splitPageRulesAndBodyStyles(rawStyles);
  const styleEl = document.createElement('style');
  styleEl.textContent = `${pageRules}\n@media print {\n${bodyStyles}\n}`;
  sheet.appendChild(styleEl);

  const content = document.createElement('div');
  content.innerHTML = htmlBody;
  sheet.appendChild(content);

  document.body.appendChild(sheet);
  document.body.setAttribute('data-cb-printing', 'true');

  // Force synchronous layout so mobile browsers commit the print sheet before opening the spooler.
  void sheet.offsetHeight;

  const scheduleCleanup = (delayMs: number) => {
    if (activePrintCleanupTimer !== null) {
      window.clearTimeout(activePrintCleanupTimer);
    }
    activePrintCleanupTimer = window.setTimeout(() => {
      activePrintCleanupTimer = null;
      if (document.getElementById('cb-print-sheet') === sheet) {
        sheet.remove();
        document.body.removeAttribute('data-cb-printing');
      }
    }, delayMs);
  };

  window.addEventListener(
    'afterprint',
    () => {
      // Delay slightly so Android Chrome/WebView finishes spooling pages before removing the sheet.
      scheduleCleanup(1500);
    },
    { once: true }
  );

  // Safety fallback in case a browser never emits afterprint.
  scheduleCleanup(60000);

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

  const nativePrintBtn = document.createElement('button');
  nativePrintBtn.type = 'button';
  nativePrintBtn.textContent = 'طباعة عبر الطابعة';
  nativePrintBtn.style.cssText =
    `background:${accent};color:${onAccent};border:none;border-radius:8px;padding:7px 14px;font-size:12px;font-weight:700;cursor:pointer;`;
  nativePrintBtn.onclick = () => {
    runTopLevelPrint(options.htmlBody, options.rawStyles, options.dir ?? 'rtl');
  };
  actions.appendChild(nativePrintBtn);

  if (options.onDownloadPdf) {
    const pdfBtn = document.createElement('button');
    pdfBtn.type = 'button';
    pdfBtn.textContent = 'حفظ PDF';
    pdfBtn.style.cssText =
      `background:#ffffff;color:${primary};border:1px solid #E5E1D8;border-radius:8px;padding:7px 14px;font-size:12px;font-weight:700;cursor:pointer;`;
    pdfBtn.onclick = () => {
      pdfBtn.disabled = true;
      pdfBtn.textContent = 'جاري التحميل...';
      void options.onDownloadPdf!().finally(() => {
        pdfBtn.disabled = false;
        pdfBtn.textContent = 'حفظ PDF';
      });
    };
    actions.appendChild(pdfBtn);
  }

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
    notice.textContent = 'تم حفظ الملف بنجاح — يمكنك أيضاً طباعته عبر الطابعة مباشرة.';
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

  // Always invoke the system/device printer dialog directly on Print without downloading any PDF file.
  try {
    runTopLevelPrint(options.htmlBody, options.rawStyles, docDir);
    return;
  } catch {
    // Only fall back to preview overlay if native printer dialog throws or is unavailable.
  }

  showPrintPreviewOverlay({
    title: options.title,
    htmlBody: options.htmlBody,
    rawStyles: options.rawStyles,
    dir: docDir,
    autoSavedPdf: false,
    onDownloadPdf: options.onDownloadPdf,
  });
}
