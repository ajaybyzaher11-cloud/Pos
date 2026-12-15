/* eslint-disable no-restricted-globals */
const DYNAMIC_BADGE_PATH = '/api/system/dynamic-badge.png';
const DYNAMIC_BADGE_CACHE_NAME = 'cb-dynamic-badge-v1';

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  try {
    const reqUrl = new URL(event.request.url);
    if (reqUrl.pathname === DYNAMIC_BADGE_PATH) {
      event.respondWith(
        caches.open(DYNAMIC_BADGE_CACHE_NAME).then(async (cache) => {
          const cached = await cache.match(DYNAMIC_BADGE_PATH);
          if (cached) return cached;
          return fetch('/notif-badge.png');
        })
      );
    }
  } catch {
    // ignore URL parse error
  }
});

async function resolveNotificationIcon(rawIcon) {
  const fallback = '/pwa-192x192.png';
  if (!rawIcon || rawIcon === fallback) {
    return fallback;
  }
  try {
    const cached = await caches.match(rawIcon);
    if (cached && cached.ok) {
      return rawIcon;
    }
  } catch {
    // ignore cache lookup error
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    const res = await fetch(rawIcon, { signal: controller.signal, cache: 'force-cache' });
    clearTimeout(timer);
    if (res && res.ok) {
      return rawIcon;
    }
  } catch {
    // fallback immediately to precached app icon so background wakeup never stalls
  }
  return fallback;
}

const dynamicBadgeCache = new Map();

function computeOtsuBadgeThreshold(values) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < values.length; i += 1) {
    const v = Math.max(0, Math.min(255, Math.round(values[i])));
    hist[v] += 1;
  }
  const total = values.length;
  if (total === 0) return 48;
  let sum = 0;
  for (let t = 0; t < 256; t += 1) sum += t * hist[t];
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

async function buildDynamicBadgeFromIconUrl(iconUrl) {
  if (!iconUrl || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
    return undefined;
  }
  if (dynamicBadgeCache.has(iconUrl)) {
    return dynamicBadgeCache.get(iconUrl);
  }
  try {
    let res = null;
    try {
      res = await caches.match(iconUrl);
    } catch {
      res = null;
    }
    if (!res || !res.ok) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 900);
      res = await fetch(iconUrl, { signal: controller.signal, cache: 'force-cache' });
      clearTimeout(timer);
    }
    if (!res || !res.ok) return undefined;

    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob);
    const sampleSize = 128;
    const srcCanvas = new OffscreenCanvas(sampleSize, sampleSize);
    const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    if (!srcCtx) return undefined;
    srcCtx.drawImage(bitmap, 0, 0, sampleSize, sampleSize);
    if (typeof bitmap.close === 'function') bitmap.close();

    const imgData = srcCtx.getImageData(0, 0, sampleSize, sampleSize);
    const data = imgData.data;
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
      const bR = [];
      const bG = [];
      const bB = [];
      for (let y = 0; y < sampleSize; y += 1) {
        for (let x = 0; x < sampleSize; x += 1) {
          if (x >= 2 && x < sampleSize - 2 && y >= 2 && y < sampleSize - 2) {
            if (x < 8 || x >= sampleSize - 8 || y < 8 || y >= sampleSize - 8) {
              const idx = (y * sampleSize + x) * 4;
              bR.push(data[idx]);
              bG.push(data[idx + 1]);
              bB.push(data[idx + 2]);
            }
          }
        }
      }
      if (bR.length === 0) return undefined;
      bR.sort((a, b) => a - b);
      bG.sort((a, b) => a - b);
      bB.sort((a, b) => a - b);
      const mid = Math.floor(bR.length / 2);
      const bgR = bR[mid];
      const bgG = bG[mid];
      const bgB = bB[mid];

      const scores = new Float32Array(totalPixels);
      const innerScores = [];
      for (let y = 0; y < sampleSize; y += 1) {
        for (let x = 0; x < sampleSize; x += 1) {
          const pIdx = y * sampleSize + x;
          const idx = pIdx * 4;
          const dr = data[idx] - bgR;
          const dg = data[idx + 1] - bgG;
          const db = data[idx + 2] - bgB;
          const distNorm = Math.min(255, Math.sqrt(dr * dr + dg * dg + db * db) / 1.732);
          scores[pIdx] = distNorm;
          if (x >= 8 && x < sampleSize - 8 && y >= 8 && y < sampleSize - 8) {
            innerScores.push(distNorm);
          }
        }
      }

      let threshold = Math.max(30, computeOtsuBadgeThreshold(innerScores));
      const fillMask = (thresh) => {
        const low = Math.max(14, thresh - 14);
        const high = Math.min(245, thresh + 14);
        const span = Math.max(1, high - low);
        let fgCount = 0;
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
            const s = scores[pIdx];
            const fgAlpha = s >= high ? 255 : s > low ? Math.round(((s - low) / span) * 255) : 0;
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
      let fgRatio = fillMask(threshold);
      if (fgRatio > 0.62) {
        fgRatio = fillMask(Math.min(210, threshold + 28));
      }
      if (fgRatio < 0.02 || fgRatio > 0.72) {
        const lumas = new Float32Array(totalPixels);
        const innerLumas = [];
        for (let y = 0; y < sampleSize; y += 1) {
          for (let x = 0; x < sampleSize; x += 1) {
            const pIdx = y * sampleSize + x;
            const idx = pIdx * 4;
            const luma = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
            lumas[pIdx] = luma;
            if (x >= 8 && x < sampleSize - 8 && y >= 8 && y < sampleSize - 8) {
              innerLumas.push(luma);
            }
          }
        }
        const lumaThresh = computeOtsuBadgeThreshold(innerLumas);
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
        if (lumaFg / totalPixels < 0.015 || lumaFg / totalPixels > 0.78) return undefined;
      }
    }

    let minX = sampleSize;
    let minY = sampleSize;
    let maxX = -1;
    let maxY = -1;
    for (let y = 1; y < sampleSize - 1; y += 1) {
      for (let x = 1; x < sampleSize - 1; x += 1) {
        const a = maskData[(y * sampleSize + x) * 4 + 3];
        if (a >= 48) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return undefined;

    const maskCanvas = new OffscreenCanvas(sampleSize, sampleSize);
    const maskCtx = maskCanvas.getContext('2d');
    if (!maskCtx) return undefined;
    maskCtx.putImageData(new ImageData(maskData, sampleSize, sampleSize), 0, 0);

    const badgeSize = 192;
    const pad = 16;
    const cropW = maxX - minX + 1;
    const cropH = maxY - minY + 1;
    const scale = Math.min((badgeSize - pad * 2) / cropW, (badgeSize - pad * 2) / cropH);
    const drawW = cropW * scale;
    const drawH = cropH * scale;
    const outCanvas = new OffscreenCanvas(badgeSize, badgeSize);
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) return undefined;
    outCtx.drawImage(maskCanvas, minX, minY, cropW, cropH, (badgeSize - drawW) / 2, (badgeSize - drawH) / 2, drawW, drawH);

    const outBlob = await outCanvas.convertToBlob({ type: 'image/png' });
    const cache = await caches.open(DYNAMIC_BADGE_CACHE_NAME);
    await cache.put(
      DYNAMIC_BADGE_PATH,
      new Response(outBlob, {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': 'no-store',
        },
      })
    );
    dynamicBadgeCache.set(iconUrl, DYNAMIC_BADGE_PATH);
    return DYNAMIC_BADGE_PATH;
  } catch {
    return undefined;
  }
}

async function resolveNotificationBadge(rawBadge, hasCustomIcon, resolvedIconUrl) {
  if (rawBadge === '/notif-badge.png') {
    return '/notif-badge.png';
  }
  if (rawBadge) {
    try {
      const cached = await caches.match(rawBadge);
      if (cached && cached.ok) return rawBadge;
    } catch {
      // ignore
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 800);
      const res = await fetch(rawBadge, { signal: controller.signal, cache: 'force-cache' });
      clearTimeout(timer);
      if (res && res.ok) return rawBadge;
    } catch {
      // fallback below
    }
  }
  if (!hasCustomIcon) {
    return '/notif-badge.png';
  }
  return buildDynamicBadgeFromIconUrl(resolvedIconUrl);
}

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { title: 'بازار كليوباترا', message: event.data.text() };
    }
  }

  const title = payload.title || 'بازار كليوباترا';
  const body = payload.message || 'يوجد إشعار جديد في النظام';
  const tag = payload.id || `cb-${Date.now()}`;
  const parsedTime = payload.created_at ? Date.parse(payload.created_at) : NaN;
  const timestamp = Number.isFinite(parsedTime) ? parsedTime : Date.now();
  const hasCustomIcon = Boolean(payload.icon && payload.icon !== '/pwa-192x192.png');

  event.waitUntil(
    resolveNotificationIcon(payload.icon).then((icon) =>
      Promise.all([
        self.registration.getNotifications({ tag }).catch(() => []),
        resolveNotificationBadge(payload.badge, hasCustomIcon, icon),
      ]).then(([existing, badge]) => {
        const alreadyShown =
          Array.isArray(existing) && existing.some((item) => item && item.silent !== true);
        const notifOptions = {
          body,
          icon,
          tag,
          timestamp,
          renotify: !alreadyShown,
          silent: alreadyShown,
          requireInteraction: false,
          dir: 'rtl',
          lang: 'ar',
          vibrate: alreadyShown ? undefined : [250, 120, 250],
          data: payload,
        };
        if (badge) {
          notifOptions.badge = badge;
        }
        return self.registration.showNotification(title, notifOptions);
      })
    )
      .catch(() =>
        self.registration.showNotification(title, {
          body,
          icon: '/pwa-192x192.png',
          tag: `cb-fb-${Date.now()}`,
          renotify: true,
          silent: false,
          requireInteraction: false,
          dir: 'rtl',
          lang: 'ar',
          vibrate: [250, 120, 250],
          data: payload,
        })
      )
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notif = event.notification.data || {};
  const params = new URLSearchParams();
  params.set('source', 'pwa');
  if (notif.kind) params.set('notifKind', String(notif.kind));
  if (notif.peer_id !== undefined && notif.peer_id !== null) {
    params.set('peerId', String(notif.peer_id));
  }
  const targetUrl = `/?${params.toString()}`;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({ type: 'NOTIFICATION_CLICK', notification: notif });
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
