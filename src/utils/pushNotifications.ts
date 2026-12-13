import { apiFetch } from '../api.ts';
import {
  getNotificationSoundMode,
  playBuiltInNotifChime,
  playCustomNotificationAudio,
  type NotificationSoundMode,
} from './notificationSound.ts';
import type { LiveNotification } from '../types.ts';

const shownOsTags = new Set<string>();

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

async function getReadyRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (!existing) {
      return null;
    }
    if (existing.active) {
      return existing;
    }
    const readyWithTimeout = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
    ]);
    return readyWithTimeout ?? existing;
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
        reason: 'المتصفح يعمل بإشعارات محلية داخل التطبيق بدون خدمة الدفع في الخلفية.',
      };
    }

    const { publicKey } = await apiFetch<{ publicKey: string }>('/api/push/vapid-public-key');
    if (!publicKey) {
      return { subscribed: false, permission, reason: 'مفتاح الإشعارات غير متوفر' };
    }

    let subscription = await reg.pushManager.getSubscription();
    if (!subscription) {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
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
    return { subscribed: false, permission, reason: 'تعذر قراءة بيانات اشتراك الجهاز' };
  } catch {
    return {
      subscribed: false,
      permission,
      reason: 'تم تفعيل الإشعارات والصوت داخل التطبيق أثناء التشغيل.',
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
      reason: 'تم تفعيل الإشعارات المنبثقة والصوت داخل التطبيق.',
    };
  }

  let permission: NotificationPermission = 'default';
  try {
    permission = Notification.permission;
    if (permission === 'default') {
      permission = await Promise.race<NotificationPermission>([
        Notification.requestPermission(),
        new Promise<NotificationPermission>((resolve) => setTimeout(() => resolve(Notification.permission), 4000)),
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
          ? 'المتصفح يمنع إشعارات النظام هنا؛ تم تفعيل التنبيهات المنبثقة والصوت داخل التطبيق.'
          : 'تم تفعيل التنبيهات المنبثقة والصوت داخل التطبيق.',
    };
  }

  return syncPushSubscription();
}

export async function showOsNotification(
  notif: LiveNotification,
  overrideMode?: NotificationSoundMode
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
  const isForeground = typeof document !== 'undefined' && document.visibilityState === 'visible';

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
    // When OS notifications are granted and the tab is backgrounded, let the device's real native notification sound play.
    // While actively visible in foreground (or when OS notifications are unavailable), play the crisp smartphone chime.
    if (!hasOsNotificationSupport || isForeground) {
      playBuiltInNotifChime();
      inAppSoundPlayed = true;
    }
  }

  if (!hasOsNotificationSupport) {
    return false;
  }

  const shouldMuteOsBanner = mode === 'muted' || inAppSoundPlayed;

  const options: NotificationOptions & { renotify?: boolean; vibrate?: number[]; silent?: boolean } = {
    body: notif.message,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: notif.id,
    renotify: false,
    silent: shouldMuteOsBanner,
    dir: 'rtl',
    lang: 'ar',
    vibrate: mode === 'muted' ? undefined : [180, 90, 180],
    data: notif,
  };

  try {
    const reg = await getReadyRegistration();
    if (reg && 'showNotification' in reg) {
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
    if (mode === 'device' && !inAppSoundPlayed) {
      playBuiltInNotifChime();
    }
    return false;
  }
}

export async function sendTestOsNotification(): Promise<{ sentViaPush: boolean; shownLocally: boolean }> {
  const testNotif: LiveNotification = {
    id: `local-test-${Date.now()}`,
    kind: 'NOTE',
    title: 'إشعار تجريبي — بازار كليوباترا',
    message: 'الإشعارات والصوت مفعّلان ويعملان بنجاح على هذا الجهاز.',
    created_at: new Date().toISOString(),
  };

  const shownLocally = await showOsNotification(testNotif);

  let sentViaPush = false;
  if (!shownLocally) {
    try {
      const res = await apiFetch<{ sent: number; total: number }>('/api/push/test', {
        method: 'POST',
      });
      sentViaPush = res.sent > 0;
    } catch {
      sentViaPush = false;
    }
  }

  return { sentViaPush, shownLocally };
}
