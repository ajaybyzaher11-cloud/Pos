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

async function getReadyRegistration(timeoutMs = 12000): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    let existing =
      (await navigator.serviceWorker.getRegistration('/')) ?? (await navigator.serviceWorker.getRegistration());
    if (!existing) {
      try {
        existing = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
      } catch {
        // ignore if /sw.js is unavailable in dev/sandbox
      }
    }
    if (existing?.active) {
      return existing;
    }
    const readyWithTimeout = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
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

async function syncPushSubscriptionOnce(): Promise<{
  subscribed: boolean;
  permission: NotificationPermission | 'unsupported';
  reason?: string;
}> {
  const permission = getNotificationPermissionState();
  if (permission !== 'granted') {
    return { subscribed: false, permission };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      subscribed: false,
      permission,
      reason: 'لا يوجد اتصال بالإنترنت حالياً لربط إشعارات الخلفية.',
    };
  }

  try {
    const reg = await getReadyRegistration();
    if (!reg || !('pushManager' in reg)) {
      return {
        subscribed: false,
        permission,
        reason: 'المتصفح الحالي أو خدمة الخلفية غير جاهزة لاستقبال الإشعارات.',
      };
    }

    const { publicKey } = await apiFetch<{ publicKey: string }>('/api/push/vapid-public-key');
    if (!publicKey) {
      return {
        subscribed: false,
        permission,
        reason: 'تعذر قراءة مفتاح إشعارات الخادم.',
      };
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
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
      return {
        subscribed: false,
        permission,
        reason: 'بيانات اشتراك إشعارات المتصفح غير مكتملة.',
      };
    }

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
  } catch (err) {
    return {
      subscribed: false,
      permission,
      reason:
        err instanceof Error && err.message
          ? `تعذر ربط إشعارات الخلفية: ${err.message}`
          : 'تعذر ربط إشعارات الجهاز حالياً، سيتم إعادة المحاولة تلقائياً.',
    };
  }
}

export async function syncPushSubscription(maxAttempts = 2): Promise<{
  subscribed: boolean;
  permission: NotificationPermission | 'unsupported';
  reason?: string;
}> {
  let lastResult = await syncPushSubscriptionOnce();
  for (let attempt = 1; attempt < maxAttempts; attempt += 1) {
    if (lastResult.subscribed || lastResult.permission !== 'granted') break;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) break;
    await new Promise((r) => setTimeout(r, 900 * attempt));
    lastResult = await syncPushSubscriptionOnce();
  }
  return lastResult;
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
        new Promise<NotificationPermission>((resolve) => setTimeout(() => resolve(Notification.permission), 10000)),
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

  return syncPushSubscription(2);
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
  const reg = hasOsNotificationSupport ? await getReadyRegistration(4000) : null;

  let openNotifs: Notification[] = [];
  if (reg && 'getNotifications' in reg) {
    try {
      openNotifs = await reg.getNotifications();
    } catch {
      openNotifs = [];
    }
  }

  const alreadyShownByPush = new Set<string>();
  for (const n of openNotifs) {
    const d = (n?.data ?? {}) as { id?: string; seenIds?: string[] };
    if (n?.tag && n.tag.startsWith('cb-')) {
      alreadyShownByPush.add(n.tag.slice(3));
    }
    if (d.id) alreadyShownByPush.add(String(d.id));
    if (Array.isArray(d.seenIds)) {
      for (const sid of d.seenIds) alreadyShownByPush.add(String(sid));
    }
  }

  const unseenInTray = freshList.filter((item) => !alreadyShownByPush.has(item.id));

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

  const targetList = unseenInTray.length > 0 ? unseenInTray : [latest];
  const primary = targetList[0];
  const parsedTime = primary.created_at ? Date.parse(primary.created_at) : NaN;
  const timestamp = Number.isFinite(parsedTime) ? parsedTime : Date.now();
  const notifTag = `cb-${primary.id}`;

  if (reg && 'showNotification' in reg) {
    const extraCount = targetList.length - 1;
    const displayTitle = extraCount > 0 ? `${primary.title} (+${extraCount})` : primary.title;
    const displayBody =
      extraCount > 0
        ? `${primary.message}\n${targetList
            .slice(1, 4)
            .map((x) => `• ${x.title}`)
            .join('\n')}`
        : primary.message;

    const options: NotificationOptions & {
      renotify?: boolean;
      vibrate?: number[];
      silent?: boolean;
      timestamp?: number;
    } = {
      body: displayBody,
      icon: resolvedIcon,
      badge: resolvedBadge,
      tag: notifTag,
      timestamp,
      renotify: true,
      silent: shouldMuteOsBanner,
      requireInteraction: false,
      dir: 'rtl',
      lang: 'ar',
      vibrate: shouldMuteOsBanner ? undefined : [250, 120, 250],
      data: {
        ...primary,
        id: primary.id,
        seenIds: targetList.map((x) => x.id),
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
    const n = new Notification(primary.title, {
      body: primary.message,
      icon: resolvedIcon,
      badge: resolvedBadge,
      tag: notifTag,
      silent: shouldMuteOsBanner,
      dir: 'rtl',
      lang: 'ar',
      data: primary,
    });
    n.onclick = () => {
      window.focus();
      window.dispatchEvent(new CustomEvent('cb-notif-click', { detail: primary }));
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
    subRes = await syncPushSubscription(2);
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
          pushReason = `تعذر تسليم إشعار الخلفية من الخادم (${res.errors[0]}).`;
        } else if (res.total === 0) {
          pushReason = 'لا يوجد اشتراك مسجل لهذا الجهاز على الخادم؛ اضغط إعادة ربط الإشعارات.';
        }
      }
    } catch (err) {
      sentViaPush = false;
      pushReason = err instanceof Error ? err.message : pushReason;
    }
  }

  if (sentViaPush || delaySeconds > 0) {
    return {
      sentViaPush,
      shownLocally: false,
      subscribed: subRes.subscribed,
      permission: subRes.permission,
      reason: pushReason,
    };
  }

  const brandName = branding?.systemName?.trim() || 'إدارة المبيعات والمخزون';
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
