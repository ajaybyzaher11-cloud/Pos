export interface ExtractedMaskResult {
  maskData: Uint8ClampedArray;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function computeOtsuThreshold(values: number[]): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < values.length; i += 1) {
    const v = Math.max(0, Math.min(255, Math.round(values[i])));
    hist[v] += 1;
  }

  const total = values.length;
  if (total === 0) return 48;

  let sum = 0;
  for (let t = 0; t < 256; t += 1) {
    sum += t * hist[t];
  }

  let sumB = 0;
  let wB = 0;
  let maxBetween = -1;
  let threshold = 48;
  let bestMB = 0;
  let bestMF = 96;

  for (let t = 0; t < 256; t += 1) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;

    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxBetween) {
      maxBetween = between;
      threshold = t;
      bestMB = mB;
      bestMF = mF;
    }
  }

  return Math.max(threshold, Math.round((bestMB + bestMF) * 0.46));
}

export function extractMonochromeMaskFromPixels(
  data: Uint8ClampedArray,
  sampleSize: number
): ExtractedMaskResult | null {
  const totalPixels = sampleSize * sampleSize;
  let transparentCount = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 24) transparentCount += 1;
  }

  const maskData = new Uint8ClampedArray(data.length);

  if (transparentCount / totalPixels >= 0.12) {
    for (let i = 0; i < data.length; i += 4) {
      maskData[i] = 255;
      maskData[i + 1] = 255;
      maskData[i + 2] = 255;
      maskData[i + 3] = data[i + 3];
    }
  } else {
    // Sample outer ring (inset 2..7px) to determine background median color cleanly
    const borderR: number[] = [];
    const borderG: number[] = [];
    const borderB: number[] = [];

    for (let y = 0; y < sampleSize; y += 1) {
      for (let x = 0; x < sampleSize; x += 1) {
        const inOuterMargin = x >= 2 && x < sampleSize - 2 && y >= 2 && y < sampleSize - 2;
        const inRing = x < 8 || x >= sampleSize - 8 || y < 8 || y >= sampleSize - 8;
        if (inOuterMargin && inRing) {
          const idx = (y * sampleSize + x) * 4;
          borderR.push(data[idx]);
          borderG.push(data[idx + 1]);
          borderB.push(data[idx + 2]);
        }
      }
    }

    if (borderR.length === 0) return null;
    borderR.sort((a, b) => a - b);
    borderG.sort((a, b) => a - b);
    borderB.sort((a, b) => a - b);

    const mid = Math.floor(borderR.length / 2);
    const bgR = borderR[mid];
    const bgG = borderG[mid];
    const bgB = borderB[mid];

    const scores = new Float32Array(totalPixels);
    const innerScores: number[] = [];
    const innerPad = Math.max(4, Math.round(sampleSize * 0.06));

    for (let y = 0; y < sampleSize; y += 1) {
      for (let x = 0; x < sampleSize; x += 1) {
        const pIdx = y * sampleSize + x;
        const idx = pIdx * 4;
        const dr = data[idx] - bgR;
        const dg = data[idx + 1] - bgG;
        const db = data[idx + 2] - bgB;
        // Euclidean RGB distance scaled from [0..441.67] into [0..255]
        const distNorm = Math.min(255, Math.sqrt(dr * dr + dg * dg + db * db) / 1.732);
        scores[pIdx] = distNorm;
        if (x >= innerPad && x < sampleSize - innerPad && y >= innerPad && y < sampleSize - innerPad) {
          innerScores.push(distNorm);
        }
      }
    }

    let threshold = Math.max(30, computeOtsuThreshold(innerScores));

    const buildAlphaAtThreshold = (thresh: number): number => {
      const low = Math.max(14, thresh - 14);
      const high = Math.min(245, thresh + 14);
      const span = Math.max(1, high - low);
      let fgCount = 0;

      for (let y = 0; y < sampleSize; y += 1) {
        for (let x = 0; x < sampleSize; x += 1) {
          const pIdx = y * sampleSize + x;
          const idx = pIdx * 4;
          // Ignore 2px outer frame edges so rounded icon borders don't form a box
          if (x < 3 || x >= sampleSize - 3 || y < 3 || y >= sampleSize - 3) {
            maskData[idx] = 255;
            maskData[idx + 1] = 255;
            maskData[idx + 2] = 255;
            maskData[idx + 3] = 0;
            continue;
          }
          const score = scores[pIdx];
          let fgAlpha = 0;
          if (score >= high) {
            fgAlpha = 255;
          } else if (score > low) {
            fgAlpha = Math.round(((score - low) / span) * 255);
          }
          const finalAlpha = Math.round((fgAlpha * data[idx + 3]) / 255);
          if (finalAlpha >= 64) fgCount += 1;
          maskData[idx] = 255;
          maskData[idx + 1] = 255;
          maskData[idx + 2] = 255;
          maskData[idx + 3] = finalAlpha;
        }
      }
      return fgCount / totalPixels;
    };

    let fgRatio = buildAlphaAtThreshold(threshold);
    if (fgRatio > 0.62) {
      threshold = Math.min(210, threshold + 28);
      fgRatio = buildAlphaAtThreshold(threshold);
    }

    if (fgRatio < 0.02 || fgRatio > 0.72) {
      // Stage 3 fallback: Otsu luminance separation (handles textured/bordered/vignette backgrounds)
      const lumas = new Float32Array(totalPixels);
      const innerLumas: number[] = [];
      for (let y = 0; y < sampleSize; y += 1) {
        for (let x = 0; x < sampleSize; x += 1) {
          const pIdx = y * sampleSize + x;
          const idx = pIdx * 4;
          const luma = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
          lumas[pIdx] = luma;
          if (x >= innerPad && x < sampleSize - innerPad && y >= innerPad && y < sampleSize - innerPad) {
            innerLumas.push(luma);
          }
        }
      }
      const lumaThresh = computeOtsuThreshold(innerLumas);
      let brightCount = 0;
      let darkCount = 0;
      for (let i = 0; i < totalPixels; i += 1) {
        if (lumas[i] >= lumaThresh) brightCount += 1;
        else darkCount += 1;
      }
      const pickBright = brightCount <= darkCount;
      let lumaFg = 0;
      for (let y = 0; y < sampleSize; y += 1) {
        for (let x = 0; x < sampleSize; x += 1) {
          const pIdx = y * sampleSize + x;
          const idx = pIdx * 4;
          if (x < 3 || x >= sampleSize - 3 || y < 3 || y >= sampleSize - 3) {
            maskData[idx] = 255;
            maskData[idx + 1] = 255;
            maskData[idx + 2] = 255;
            maskData[idx + 3] = 0;
            continue;
          }
          const delta = pickBright ? lumas[pIdx] - lumaThresh : lumaThresh - lumas[pIdx];
          const fgAlpha = delta >= 12 ? 255 : delta > -12 ? Math.round(((delta + 12) / 24) * 255) : 0;
          const finalAlpha = Math.round((fgAlpha * data[idx + 3]) / 255);
          if (finalAlpha >= 64) lumaFg += 1;
          maskData[idx] = 255;
          maskData[idx + 1] = 255;
          maskData[idx + 2] = 255;
          maskData[idx + 3] = finalAlpha;
        }
      }
      if (lumaFg / totalPixels < 0.015 || lumaFg / totalPixels > 0.78) {
        return null;
      }
    }
  }

  // Remove isolated single-pixel specks and locate tight foreground bounding box
  let minX = sampleSize;
  let minY = sampleSize;
  let maxX = -1;
  let maxY = -1;
  for (let y = 1; y < sampleSize - 1; y += 1) {
    for (let x = 1; x < sampleSize - 1; x += 1) {
      const idx = (y * sampleSize + x) * 4 + 3;
      const alpha = maskData[idx];
      if (alpha >= 48) {
        const n1 = maskData[((y - 1) * sampleSize + x) * 4 + 3] >= 48 ? 1 : 0;
        const n2 = maskData[((y + 1) * sampleSize + x) * 4 + 3] >= 48 ? 1 : 0;
        const n3 = maskData[(y * sampleSize + (x - 1)) * 4 + 3] >= 48 ? 1 : 0;
        const n4 = maskData[(y * sampleSize + (x + 1)) * 4 + 3] >= 48 ? 1 : 0;
        if (n1 + n2 + n3 + n4 === 0) {
          maskData[idx] = 0;
          continue;
        }
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return { maskData, minX, minY, maxX, maxY };
}

export async function extractMonochromeBadgeBlob(img: HTMLImageElement): Promise<Blob | null> {
  const sampleSize = 128;
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = sampleSize;
  srcCanvas.height = sampleSize;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) return null;

  srcCtx.clearRect(0, 0, sampleSize, sampleSize);
  srcCtx.imageSmoothingEnabled = true;
  srcCtx.imageSmoothingQuality = 'high';
  srcCtx.drawImage(img, 0, 0, sampleSize, sampleSize);

  const imgData = srcCtx.getImageData(0, 0, sampleSize, sampleSize);
  const extracted = extractMonochromeMaskFromPixels(imgData.data, sampleSize);
  if (!extracted) return null;

  const { maskData, minX, minY, maxX, maxY } = extracted;

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = sampleSize;
  maskCanvas.height = sampleSize;
  const maskCtx = maskCanvas.getContext('2d');
  if (!maskCtx) return null;
  maskCtx.putImageData(new ImageData(new Uint8ClampedArray(maskData), sampleSize, sampleSize), 0, 0);

  const badgeSize = 192;
  const padding = 16;
  const maxSpan = badgeSize - padding * 2;
  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;
  const scale = Math.min(maxSpan / cropW, maxSpan / cropH);
  const drawW = cropW * scale;
  const drawH = cropH * scale;
  const offsetX = (badgeSize - drawW) / 2;
  const offsetY = (badgeSize - drawH) / 2;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = badgeSize;
  outCanvas.height = badgeSize;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return null;

  outCtx.clearRect(0, 0, badgeSize, badgeSize);
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(maskCanvas, minX, minY, cropW, cropH, offsetX, offsetY, drawW, drawH);

  return new Promise<Blob | null>((resolve) => {
    outCanvas.toBlob((blob) => resolve(blob), 'image/png', 0.95);
  });
}

export async function buildAppIconVariants(
  mainBlob: Blob
): Promise<{ icon192: Blob; iconMaskable: Blob; iconBadge: Blob | null }> {
  const objectUrl = URL.createObjectURL(mainBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('تعذر تجهيز مقاسات أيقونة التطبيق'));
      el.src = objectUrl;
    });

    const renderPng = (size: number, padRatio: number, bgHex?: string) =>
      new Promise<Blob>((resolve, reject) => {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('تعذر تهيئة أداة تجهيز الأيقونة'));
          return;
        }
        if (bgHex) {
          ctx.fillStyle = bgHex;
          ctx.fillRect(0, 0, size, size);
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        const inset = Math.round(size * padRatio);
        const drawSize = size - inset * 2;
        ctx.drawImage(img, inset, inset, drawSize, drawSize);
        canvas.toBlob(
          (res) => {
            if (res) resolve(res);
            else reject(new Error('تعذر حفظ مقاس أيقونة التطبيق'));
          },
          'image/png',
          0.95
        );
      });

    const [icon192, iconMaskable, iconBadge] = await Promise.all([
      renderPng(192, 0),
      renderPng(512, 0.08, '#132238'),
      extractMonochromeBadgeBlob(img).catch(() => null),
    ]);
    return { icon192, iconMaskable, iconBadge };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function buildBadgeBlobFromUrl(imageUrl: string): Promise<Blob | null> {
  const res = await fetch(imageUrl, { cache: 'force-cache' });
  if (!res.ok) return null;
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('image load error'));
      el.src = objectUrl;
    });
    return await extractMonochromeBadgeBlob(img);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
