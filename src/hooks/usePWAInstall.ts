import { useCallback, useEffect, useState } from 'react';
import { clearPwaStoredSession } from '../api.ts';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let cachedDeferredPrompt: BeforeInstallPromptEvent | null = null;
let listenersInitialized = false;
const promptSubscribers = new Set<(event: BeforeInstallPromptEvent | null) => void>();
const installedSubscribers = new Set<(installed: boolean) => void>();

function notifyPromptSubscribers() {
  for (const cb of promptSubscribers) cb(cachedDeferredPrompt);
}

function notifyInstalledSubscribers(installed: boolean) {
  for (const cb of installedSubscribers) cb(installed);
}

export function initPWAInstallListener() {
  if (listenersInitialized || typeof window === 'undefined') return;
  listenersInitialized = true;

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    cachedDeferredPrompt = e as BeforeInstallPromptEvent;
    notifyPromptSubscribers();
  });

  window.addEventListener('appinstalled', () => {
    clearPwaStoredSession();
    cachedDeferredPrompt = null;
    notifyPromptSubscribers();
    notifyInstalledSubscribers(true);
  });
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    () => cachedDeferredPrompt
  );
  const [isInstalled, setIsInstalled] = useState<boolean>(() => detectStandalone());
  const [isIOS, setIsIOS] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  useEffect(() => {
    initPWAInstallListener();
    setIsInstalled(detectStandalone());
    setDeferredPrompt(cachedDeferredPrompt);

    const ios =
      /iPad|iPhone|iPod/.test(navigator.userAgent) &&
      !(window as unknown as { MSStream?: unknown }).MSStream;
    setIsIOS(ios);

    const onPromptChange = (ev: BeforeInstallPromptEvent | null) => setDeferredPrompt(ev);
    const onInstalledChange = (val: boolean) => {
      setIsInstalled(val);
      if (val) setShowIOSGuide(false);
    };

    promptSubscribers.add(onPromptChange);
    installedSubscribers.add(onInstalledChange);

    return () => {
      promptSubscribers.delete(onPromptChange);
      installedSubscribers.delete(onInstalledChange);
    };
  }, []);

  const promptInstall = useCallback(async () => {
    const promptEvent = deferredPrompt || cachedDeferredPrompt;
    if (promptEvent) {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      if (outcome === 'accepted') {
        clearPwaStoredSession();
        cachedDeferredPrompt = null;
        setDeferredPrompt(null);
        notifyPromptSubscribers();
      }
      return;
    }
    if (isIOS) {
      setShowIOSGuide(true);
    }
  }, [deferredPrompt, isIOS]);

  const canInstall = !isInstalled && (Boolean(deferredPrompt) || isIOS);

  return {
    canInstall,
    isInstalled,
    isIOS,
    showIOSGuide,
    setShowIOSGuide,
    promptInstall,
  };
}
