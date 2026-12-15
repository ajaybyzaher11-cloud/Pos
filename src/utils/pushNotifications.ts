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
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 8000)),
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

  try {
    const reg = await getReadyRegistration();
    if (!reg || !('pushManager' in reg)) {
      return {
        subscribed: false,
        permission,
        reason: 'المتصفح الحالي لا يدعم خدمة إشعارات الخلفية؛ ثبت التطبيق على الشاشة الرئيسية أو افتحه في كروم.',
      };
    }

    const { publicKey } = await apiFetch<{ publicKey: string }>('/api/push/vapid-public-key');
    if (!publicKey) {
      return { subscribed: false, permission, reason: 'مفتاح الإشعارات غير متوفر على الخادم.' };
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
    return { subscribed: false, permission, reason: 'تعذر قراءة بيانات اشتراك إشعارات هذا الجهاز.' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    return {
      subscribed: false,
      permission,
      reason: msg
        ? `تعذر ربط إشعارات خارج المتصفح (${msg}).`
        : 'تعذر ربط إشعارات خارج المتصفح على هذا المتصفح حالياً.',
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

export async function showOsNotification(
  notif: LiveNotification,
  overrideMode?: NotificationSoundMode,
  branding?: OsNotificationBranding
): Promise<boolean> {
  const mode = overrideMode ?? getNotificationSoundMode();
  if (shownOsTags.has(notif.id)) return true;

  shownOsTags.add(notif.id);
  if (shownOsTags.size > 150) {
    const oldest = shownOsTags.values().next().value;
    if (oldest) shownOsTags.delete(oldest);
  }

  const hasOsNotificationSupport =
    typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted';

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
    // Never play the browser's synthetic chime when OS notifications are permitted;
    // let the operating system play the device's real notification sound.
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
    ? branding?.systemLogoBadgeUrl || (await ensureDynamicBadgeUrl(resolvedIcon))
    : '/notif-badge.png';
  const parsedTime = notif.created_at ? Date.parse(notif.created_at) : NaN;
  const timestamp = Number.isFinite(parsedTime) ? parsedTime : Date.now();

  const options: NotificationOptions & {
    renotify?: boolean;
    vibrate?: number[];
    silent?: boolean;
    timestamp?: number;
  } = {
    body: notif.message,
    icon: resolvedIcon,
    ...(resolvedBadge ? { badge: resolvedBadge } : {}),
    tag: notif.id,
    timestamp,
    renotify: true,
    silent: shouldMuteOsBanner,
    dir: 'rtl',
    lang: 'ar',
    vibrate: mode === 'muted' ? undefined : [250, 120, 250],
    data: notif,
  };

  try {
    const reg = await getReadyRegistration();
    if (reg && 'showNotification' in reg) {
      try {
        const existing = await reg.getNotifications({ tag: notif.id });
        if (Array.isArray(existing) && existing.length > 0) {
          return true;
        }
      } catch {
        // ignore getNotifications failure and continue
      }
      await reg.showNotification(notif.title, options);
      return true;
    }
  } catch {
    // fallback to window Notification below
  }

  try {
    const n = new Notification(notif.title, options);
    n.onclick = () => {
      window.focus();
      window.dispatchEvent(new CustomEvent('cb-notif-click', { detail: notif }));
      n.close();
    };
    return true;
  } catch {
    return false;
  }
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
