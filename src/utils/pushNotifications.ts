import { apiFetch } from '../api.ts';
import {
  getNotificationSoundMode,
  playBuiltInNotifChime,
  playCustomNotificationAudio,
  type NotificationSoundMode,
} from './notificationSound.ts';
import { buildBadgeBlobFromUrl } from './logoBadge.ts';
import type { LiveNotification } from '../types.ts';

const shownOsTags = new Set<string>();
const dynamicBadgeReadyIcons = new Set<string>();
const DYNAMIC_BADGE_PATH = '/api/system/dynamic-badge.png';
const DYNAMIC_BADGE_CACHE_NAME = 'cb-dynamic-badge-v1';
const APP_LOGOS_CACHE_NAME = 'cb-app-logos-v1';
const UNIFIED_NOTIF_TAG = 'cb-bazaar-live';

async function ensureDynamicBadgeUrl(imageUrl: string): Promise<string | undefined> {
  if (dynamicBadgeReadyIcons.has(imageUrl)) return DYNAMIC_BADGE_PATH;
  try {
    const blob = await buildBadgeBlobFromUrl(imageUrl);
    if (!blob) return undefined;
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(DYNAMIC_BADGE_CACHE_NAME);
      await cache.put(
        DYNAMIC_BADGE_PATH,
        new Response(blob, {
          status: 200,
          headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' },
        })
      );
      dynamicBadgeReadyIcons.add(imageUrl);
      return DYNAMIC_BADGE_PATH;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function precacheNotificationBranding(branding?: OsNotificationBranding): Promise<void> {
  if (typeof window === 'undefined') return;
  const iconUrl = branding?.systemLogoUrl || null;
  const badgeUrl = branding?.systemLogoBadgeUrl || null;
  const urls = ['/pwa-192x192.png', '/notif-badge.png', iconUrl, badgeUrl].filter(
    (u): u is string => typeof u === 'string' && u.startsWith('/')
  );

  try {
    if (typeof caches !== 'undefined' && urls.length > 0) {
      const cache = await caches.open(APP_LOGOS_CACHE_NAME);
      await Promise.allSettled(
        urls.map(async (u) => {
          const hit = await cache.match(u);
          if (hit && hit.ok) return;
          const res = await fetch(u, { cache: 'force-cache' });
          if (res && res.ok) {
            await cache.put(u, res.clone());
          }
        })
      );
    }
  } catch {
    // ignore cache warm failure
  }

  if (iconUrl && !badgeUrl) {
    void ensureDynamicBadgeUrl(iconUrl);
  }

  try {
    if ('serviceWorker' in navigator) {
      const payload = {
        type: 'PRECACHE_BRANDING',
        iconUrl: iconUrl || undefined,
        badgeUrl: badgeUrl || undefined,
      };
      navigator.serviceWorker.controller?.postMessage(payload);
      const reg =
        (await navigator.serviceWorker.getRegistration('/')) ??
        (await navigator.serviceWorker.getRegistration());
      reg?.active?.postMessage(payload);
    }
  } catch {
    // ignore postMessage failure
  }
}

export function clearShownOsTags(): void {
  shownOsTags.clear();
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function getNotificationPermissionState(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

function keysEqual(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const view = new Uint8Array(a);
  if (view.length !== b.length) return false;
  for (let i = 0; i < view.length; i += 1) {
    if (view[i] !== b[i]) return false;
  }
  return true;
}

async function getReadyRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    let existing =
      (await navigator.serviceWorker.getRegistration('/')) ?? (await navigator.serviceWorker.getRegistration());
    if (!existing) {
      try {
        existing = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      } catch {
        // ignore if /sw.js is unavailable in dev/sandbox
      }
    }
    if (existing?.waiting) {
      existing.waiting.postMessage({ type: 'SKIP_WAITING' });
    }
    if (existing?.active) {
      return existing;
    }
    const readyWithTimeout = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);
    if (readyWithTimeout?.active) {
      return readyWithTimeout;
    }
    return existing?.active ? existing : null;
  } catch {
    return null;
  }
}

export function playConfiguredNotificationSound(overrideMode?: NotificationSoundMode): Promise<boolean> {
  const mode = overrideMode ?? getNotificationSoundMode();
  if (mode === 'muted') {
    return Promise.resolve(false);
  }
  if (mode === 'custom') {
    return playCustomNotificationAudio().then((played) => {
      if (!played) {
        playBuiltInNotifChime();
      }
      return true;
    });
  }
  playBuiltInNotifChime();
  return Promise.resolve(true);
}

export async function syncPushSubscription(): Promise<{
  subscribed: boolean;
  permission: NotificationPermission | 'unsupported';
  reason?: string;
}> {
  const permission = getNotificationPermissionState();
  if (permission !== 'granted') {
    return { subscribed: false, permission };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { subscribed: false, permission };
  }

  try {
    const reg = await getReadyRegistration();
    if (!reg || !('pushManager' in reg)) {
      return {
        subscribed: false,
        permission,
        reason: 'المتصفح الحالي لا يدعم إشعارات الخلفية.',
      };
    }

    const { publicKey } = await apiFetch<{ publicKey: string }>('/api/push/vapid-public-key');
    if (!publicKey) {
      return { subscribed: false, permission };
    }

    const expectedAppKey = urlBase64ToUint8Array(publicKey);
    let subscription = await reg.pushManager.getSubscription();
    if (subscription && !keysEqual(subscription.options?.applicationServerKey, expectedAppKey)) {
      try {
        await subscription.unsubscribe();
      } catch {
        // ignore unsubscribe error
      }
      subscription = null;
    }

    if (!subscription) {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedAppKey,
      });
    }

    const json = subscription.toJSON();
    if (json.endpoint && json.keys?.p256dh && json.keys?.auth) {
      await apiFetch('/api/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: {
            p256dh: json.keys.p256dh,
            auth: json.keys.auth,
          },
          userAgent: navigator.userAgent,
        }),
      });
      return { subscribed: true, permission };
    }
    return { subscribed: false, permission };
  } catch {
    return {
      subscribed: false,
      permission,
      reason: 'تعذر ربط إشعارات الجهاز حالياً، سيتم إعادة المحاولة تلقائياً.',
    };
  }
}

export async function requestAndSubscribePush(): Promise<{
  subscribed: boolean;
  permission: NotificationPermission | 'unsupported';
  reason?: string;
}> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return {
      subscribed: false,
      permission: 'unsupported',
      reason: 'هذا المتصفح لا يدعم إشعارات النظام؛ يمكنك استخدام التطبيق من متصفح كروم أو تثبيته كتطبيق.',
    };
  }

  let permission: NotificationPermission = 'default';
  try {
    permission = Notification.permission;
    if (permission === 'default') {
      permission = await Promise.race<NotificationPermission>([
        Notification.requestPermission(),
        new Promise<NotificationPermission>((resolve) => setTimeout(() => resolve(Notification.permission), 5000)),
      ]);
    }
  } catch {
    permission = getNotificationPermissionState() === 'granted' ? 'granted' : 'denied';
  }

  if (permission !== 'granted') {
    return {
      subscribed: false,
      permission,
      reason:
        permission === 'denied'
          ? 'تم حظر إشعارات الموقع من إعدادات المتصفح؛ افتح أيقونة القفل بجانب عنوان الموقع وفعّل الإشعارات ثم أعد المحاولة.'
          : 'يرجى الضغط على "سماح" عند ظهور نافذة إذن الإشعارات لتصل الإشعارات خارج المتصفح بصوت الهاتف.',
    };
  }

  return syncPushSubscription();
}

export async function unsubscribePushSubscription(authToken: string): Promise<void> {
  if (!authToken || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  try {
    const reg =
      (await navigator.serviceWorker.getRegistration('/')) ?? (await navigator.serviceWorker.getRegistration());
    if (!reg || !('pushManager' in reg)) return;
    const sub = await reg.pushManager.getSubscription();
    const endpoint = sub?.endpoint?.trim();
    if (!endpoint) return;

    await fetch('/api/push/unsubscribe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ endpoint }),
      keepalive: true,
    });
  } catch {
    // ignore cleanup failures on logout
  }
}

export interface OsNotificationBranding {
  systemName?: string;
  systemLogoUrl?: string | null;
  systemLogoBadgeUrl?: string | null;
}

interface CompactNotifEntry {
  id: string;
  kind: LiveNotification['kind'];
  title: string;
  message: string;
  peer_id?: number | 'group' | null;
  created_at: string;
}

function toCompactNotifEntry(n: LiveNotification): CompactNotifEntry {
  return {
    id: String(n.id),
    kind: n.kind,
    title: String(n.title || ''),
    message: String(n.message || ''),
    peer_id: n.peer_id ?? null,
    created_at: n.created_at || new Date().toISOString(),
  };
}

export async function showOsNotificationsBatch(
  incomingList: LiveNotification[],
  overrideMode?: NotificationSoundMode,
  branding?: OsNotificationBranding
): Promise<boolean> {
  const mode = overrideMode ?? getNotificationSoundMode();
  const freshList = incomingList.filter((n) => n && n.id && !shownOsTags.has(n.id));
  if (freshList.length === 0) return true;

  for (const item of freshList) {
    shownOsTags.add(item.id);
    if (shownOsTags.size > 150) {
      const oldest = shownOsTags.values().next().value;
      if (oldest) shownOsTags.delete(oldest);
    }
  }

  const hasOsNotificationSupport =
    typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted';

  const latest = freshList[0];
  const reg = hasOsNotificationSupport ? await getReadyRegistration() : null;

  let openNotifs: Notification[] = [];
  if (reg && 'getNotifications' in reg) {
    try {
      openNotifs = await reg.getNotifications();
    } catch {
      openNotifs = [];
    }
  }

  const unifiedExisting = openNotifs.find((n) => n && n.tag === UNIFIED_NOTIF_TAG);
  const existingData = (unifiedExisting?.data ?? {}) as {
    items?: CompactNotifEntry[];
    seenIds?: string[];
  };
  const existingSeenIds = Array.isArray(existingData.seenIds) ? existingData.seenIds.map(String) : [];
  const unseenInTray = freshList.filter((item) => !existingSeenIds.includes(item.id));

  // If Web Push already displayed every notification in this batch, do not double-chime or re-flash OS popup.
  if (hasOsNotificationSupport && reg && unseenInTray.length === 0) {
    return true;
  }

  let inAppSoundPlayed = false;
  if (mode === 'custom') {
    inAppSoundPlayed = await playCustomNotificationAudio();
    if (!inAppSoundPlayed) {
      playBuiltInNotifChime();
      inAppSoundPlayed = true;
    }
  } else if (mode === 'builtin') {
    playBuiltInNotifChime();
    inAppSoundPlayed = true;
  } else if (mode === 'device') {
    if (!hasOsNotificationSupport) {
      playBuiltInNotifChime();
      inAppSoundPlayed = true;
    }
  }

  if (!hasOsNotificationSupport) {
    return false;
  }

  const isAppVisible = typeof document !== 'undefined' && document.visibilityState === 'visible';
  const shouldMuteOsBanner = mode === 'muted' || (mode !== 'device' && inAppSoundPlayed && isAppVisible);
  const hasCustomLogo = Boolean(branding?.systemLogoUrl);
  const resolvedIcon = branding?.systemLogoUrl || '/pwa-192x192.png';
  const resolvedBadge = hasCustomLogo
    ? branding?.systemLogoBadgeUrl || (await ensureDynamicBadgeUrl(resolvedIcon)) || '/notif-badge.png'
    : '/notif-badge.png';
  const parsedTime = latest.created_at ? Date.parse(latest.created_at) : NaN;
  const timestamp = Number.isFinite(parsedTime) ? parsedTime : Date.now();

  if (reg && 'showNotification' in reg) {
    const strayNotifs = openNotifs.filter((n) => n && n.tag !== UNIFIED_NOTIF_TAG);
    const prevItems = Array.isArray(existingData.items) ? existingData.items : [];
    const strayItems: CompactNotifEntry[] = strayNotifs.map((n) => {
      const d = (n.data ?? {}) as Partial<LiveNotification>;
      const rawTs = (n as Notification & { timestamp?: number }).timestamp;
      return {
        id: String(n.tag || d.id || `old-${Date.now()}`),
        kind: d.kind || 'NOTE',
        title: String(n.title || ''),
        message: String(n.body || ''),
        peer_id: d.peer_id ?? null,
        created_at: typeof rawTs === 'number' ? new Date(rawTs).toISOString() : new Date().toISOString(),
      };
    });

    const incomingEntries = unseenInTray.map(toCompactNotifEntry);
    const mergedItems: CompactNotifEntry[] = [];
    const idSet = new Set<string>();
    for (const entry of [...incomingEntries, ...prevItems, ...strayItems]) {
      if (!entry.id || idSet.has(entry.id)) continue;
      idSet.add(entry.id);
      mergedItems.push(entry);
      if (mergedItems.length >= 5) break;
    }

    const seenIds = Array.from(
      new Set([...unseenInTray.map((x) => x.id), ...existingSeenIds])
    ).slice(0, 25);

    for (const stray of strayNotifs) {
      try {
        stray.close();
      } catch {
        // ignore
      }
    }

    const displayTitle =
      mergedItems.length > 1 ? `${latest.title} (+${mergedItems.length - 1})` : latest.title;
    const displayBody =
      mergedItems.length > 1
        ? `${latest.message}\n${mergedItems
            .slice(1, 4)
            .map((x) => `• ${x.title}`)
            .join('\n')}`
        : latest.message;

    const options: NotificationOptions & {
      renotify?: boolean;
      vibrate?: number[];
      silent?: boolean;
      timestamp?: number;
    } = {
      body: displayBody,
      icon: resolvedIcon,
      badge: resolvedBadge,
      tag: UNIFIED_NOTIF_TAG,
      timestamp,
      renotify: true,
      silent: shouldMuteOsBanner,
      requireInteraction: false,
      dir: 'rtl',
      lang: 'ar',
      vibrate: shouldMuteOsBanner ? undefined : [250, 120, 250],
      data: {
        ...latest,
        items: mergedItems,
        seenIds,
      },
    };

    try {
      await reg.showNotification(displayTitle, options);
      return true;
    } catch {
      // fallback to window Notification below
    }
  }

  try {
    const n = new Notification(latest.title, {
      body: latest.message,
      icon: resolvedIcon,
      badge: resolvedBadge,
      tag: UNIFIED_NOTIF_TAG,
      silent: shouldMuteOsBanner,
      dir: 'rtl',
      lang: 'ar',
      data: latest,
    });
    n.onclick = () => {
      window.focus();
      window.dispatchEvent(new CustomEvent('cb-notif-click', { detail: latest }));
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}

export async function showOsNotification(
  notif: LiveNotification,
  overrideMode?: NotificationSoundMode,
  branding?: OsNotificationBranding
): Promise<boolean> {
  return showOsNotificationsBatch([notif], overrideMode, branding);
}

export async function sendTestOsNotification(
  branding?: OsNotificationBranding,
  delaySeconds = 0
): Promise<{
  sentViaPush: boolean;
  shownLocally: boolean;
  subscribed: boolean;
  permission: NotificationPermission | 'unsupported';
  reason?: string;
}> {
  let subRes: { subscribed: boolean; permission: NotificationPermission | 'unsupported'; reason?: string };
  const currentPerm = getNotificationPermissionState();
  if (currentPerm === 'default') {
    subRes = await requestAndSubscribePush();
  } else if (currentPerm === 'granted') {
    subRes = await syncPushSubscription();
  } else {
    subRes = { subscribed: false, permission: currentPerm };
  }

  let sentViaPush = false;
  let pushReason = subRes.reason;

  if (subRes.subscribed) {
    try {
      const res = await apiFetch<{ sent: number; total: number; errors?: string[] }>('/api/push/test', {
        method: 'POST',
        body: JSON.stringify({ delaySeconds }),
        keepalive: delaySeconds > 0,
      });
      sentViaPush = res.sent > 0;
      if (!sentViaPush) {
        if (res.errors && res.errors.length > 0) {
          pushReason = `تعذر تسليم إشعار الدفع من الخادم (${res.errors[0]}).`;
        } else if (res.total === 0) {
          pushReason = 'لا يوجد اشتراك مسجل لهذا الجهاز على الخادم؛ اضغط إعادة ربط الإشعارات.';
        }
      }
    } catch (err) {
      sentViaPush = false;
      pushReason = err instanceof Error ? err.message : pushReason;
    }
  }

  if (sentViaPush) {
    return {
      sentViaPush: true,
      shownLocally: false,
      subscribed: true,
      permission: subRes.permission,
    };
  }

  const brandName = branding?.systemName?.trim() || 'بازار كليوباترا';
  const testNotif: LiveNotification = {
    id: `local-test-${Date.now()}`,
    kind: 'NOTE',
    title: `إشعار تجريبي — ${brandName}`,
    message: 'تم إظهار الإشعار على شاشة الجهاز بصوت الإشعارات الأصلي.',
    created_at: new Date().toISOString(),
  };

  const shownLocally = await showOsNotification(testNotif, undefined, branding);

  return {
    sentViaPush: false,
    shownLocally,
    subscribed: subRes.subscribed,
    permission: subRes.permission,
    reason: pushReason,
  };
}
