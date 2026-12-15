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
  const data = imgData.data;
  const totalPixels = sampleSize * sampleSize;

  let transparentCount = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 24) transparentCount += 1;
  }

  const maskData = new Uint8ClampedArray(data.length);

  if (transparentCount / totalPixels >= 0.12) {
    // Transparent PNG: keep alpha silhouette in pure white
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3];
      maskData[i] = 255;
      maskData[i + 1] = 255;
      maskData[i + 2] = 255;
      maskData[i + 3] = alpha;
    }
  } else {
    // Opaque square/cropped logo: isolate foreground emblem from uniform edge background
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let borderCount = 0;

    for (let y = 0; y < sampleSize; y += 1) {
      for (let x = 0; x < sampleSize; x += 1) {
        if (x < 4 || x >= sampleSize - 4 || y < 4 || y >= sampleSize - 4) {
          const idx = (y * sampleSize + x) * 4;
          sumR += data[idx];
          sumG += data[idx + 1];
          sumB += data[idx + 2];
          borderCount += 1;
        }
      }
    }

    if (borderCount === 0) return null;
    const bgR = sumR / borderCount;
    const bgG = sumG / borderCount;
    const bgB = sumB / borderCount;

    let spreadSum = 0;
    for (let y = 0; y < sampleSize; y += 1) {
      for (let x = 0; x < sampleSize; x += 1) {
        if (x < 4 || x >= sampleSize - 4 || y < 4 || y >= sampleSize - 4) {
          const idx = (y * sampleSize + x) * 4;
          const dr = data[idx] - bgR;
          const dg = data[idx + 1] - bgG;
          const db = data[idx + 2] - bgB;
          spreadSum += Math.sqrt(dr * dr + dg * dg + db * db);
        }
      }
    }

    const avgSpread = spreadSum / borderCount;
    if (avgSpread > 36) {
      // Background is not uniform enough to isolate a clean monochrome emblem
      return null;
    }

    let fgCount = 0;
    for (let i = 0; i < data.length; i += 4) {
      const dr = data[i] - bgR;
      const dg = data[i + 1] - bgG;
      const db = data[i + 2] - bgB;
      const dist = Math.sqrt(dr * dr + dg * dg + db * db);

      let fgAlpha = 0;
      if (dist >= 56) {
        fgAlpha = 255;
      } else if (dist > 22) {
        fgAlpha = Math.round(((dist - 22) / 34) * 255);
      }

      const finalAlpha = Math.round((fgAlpha * data[i + 3]) / 255);
      if (finalAlpha >= 64) fgCount += 1;

      maskData[i] = 255;
      maskData[i + 1] = 255;
      maskData[i + 2] = 255;
      maskData[i + 3] = finalAlpha;
    }

    const fgRatio = fgCount / totalPixels;
    if (fgRatio < 0.025 || fgRatio > 0.72) {
      return null;
    }
  }

  // Find bounding box of extracted white silhouette so it fits crisp & centered at 96x96
  let minX = sampleSize;
  let minY = sampleSize;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < sampleSize; y += 1) {
    for (let x = 0; x < sampleSize; x += 1) {
      const alpha = maskData[(y * sampleSize + x) * 4 + 3];
      if (alpha >= 48) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = sampleSize;
  maskCanvas.height = sampleSize;
  const maskCtx = maskCanvas.getContext('2d');
  if (!maskCtx) return null;
  maskCtx.putImageData(new ImageData(maskData, sampleSize, sampleSize), 0, 0);

  const badgeSize = 96;
  const padding = 10;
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
