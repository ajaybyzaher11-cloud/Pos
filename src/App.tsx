import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  BellRing,
  Check,
  ClipboardList,
  Clock,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShoppingCart,
  Store,
  Truck,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import {
  apiFetch,
  formatMoney,
  formatTimeOnly,
  getAuthToken,
  setAuthToken,
  setUnauthorizedHandler,
} from './api.ts';
import { AuthScreen } from './components/AuthScreen.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { InventoryView } from './components/InventoryView.tsx';
import { InvoicesReturnsDamageView } from './components/InvoicesReturnsDamageView.tsx';
import { NotesAndChatView } from './components/NotesAndChatView.tsx';
import { OfflineBanner, OfflineScreen } from './components/OfflineOverlay.tsx';
import { PosView } from './components/PosView.tsx';
import { DesktopDownloadButton } from './components/DesktopDownloadButton.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { ReportsView } from './components/ReportsView.tsx';
import { getProductDisplayCode } from './utils/barcode.ts';
import { SuppliersView } from './components/SuppliersView.tsx';
import {
  DEFAULT_BAZAAR_NAME,
  DEFAULT_THEME_COLORS,
  applySystemThemeColors,
  cacheLogoDataUrlFromUrl,
  clearCachedLogoDataUrl,
  hasCachedSystemSettingsInStorage,
  resolveThemeColors,
  setActiveBazaarName,
  syncDocumentBrandingMeta,
} from './utils/branding.ts';
import { matchesSearch } from './utils/search.ts';
import { AppUpdateOverlays } from './components/AppUpdateOverlays.tsx';
import {
  applyAppUpdate,
  checkForAppUpdate,
  clearJustUpdatedBanner,
  dismissUpdateBanner,
  getAppUpdateState,
  restoreUpdateBanner,
  subscribeAppUpdate,
  type AppUpdateState,
} from './utils/appUpdater.ts';
import { BrandLogo } from './components/BrandLogo.tsx';
import { AvatarSettingsModal, UserAvatar, type AvatarModalTarget } from './components/UserAvatar.tsx';
import { SystemSettingsView } from './components/SystemSettingsView.tsx';
import { UsersView } from './components/UsersView.tsx';
import { NotificationConsentModal, NotificationSoundControls } from './components/NotificationConsentAndSound.tsx';
import { useOnlineStatus } from './hooks/useOnlineStatus.ts';
import {
  clearCustomNotificationAudio,
  getCustomAudioMeta,
  getNotificationSoundMode,
  getUserNotifChoice,
  loadPresentedNotifState,
  playCustomNotificationAudio,
  preloadCustomNotificationAudio,
  saveCustomNotificationAudio,
  savePresentedNotifIds,
  setNotificationSoundMode,
  setNotificationSoundUser,
  setUserNotifChoice,
  stopCustomNotificationAudio,
  subscribeCustomAudioPlaying,
  unlockNotificationAudio,
  type CustomAudioMeta,
  type NotificationSoundMode,
} from './utils/notificationSound.ts';
import { buildBadgeBlobFromUrl } from './utils/logoBadge.ts';
import {
  clearShownOsTags,
  getNotificationPermissionState,
  precacheNotificationBranding,
  requestAndSubscribePush,
  sendTestOsNotification,
  showOsNotification,
  showOsNotificationsBatch,
  syncPushSubscription,
  unsubscribePushSubscription,
} from './utils/pushNotifications.ts';
import {
  getUserRoleDisplay,
  type AlertsResponse,
  type CategoryItem,
  type ChatAvatarSettings,
  type ChatUnreadSummary,
  type DamageLogAdmin,
  type DamageLogSeller,
  type DashboardData,
  type Invoice,
  type LiveNotification,
  type NoteItem,
  type ProductAdmin,
  type ProductSeller,
  type PublicUser,
  type ReturnRequest,
  type StocktakingRow,
  type SuppliersDashboardData,
  type SystemSettings,
} from './types.ts';

type TabId =
  | 'dashboard'
  | 'pos'
  | 'inventory'
  | 'stocktaking'
  | 'suppliers'
  | 'invoices'
  | 'today_sales'
  | 'returns_damage'
  | 'reports'
  | 'notes_chat'
  | 'users'
  | 'settings';

function getDismissedStorageKey(userId: number): string {
  return `cb_dismissed_alerts_${userId}`;
}

function getPendingDismissStorageKey(userId: number): string {
  return `cb_pending_dismiss_alerts_${userId}`;
}

const CACHED_SYSTEM_SETTINGS_KEY = 'cb_cached_system_settings_v1';

function loadCachedSystemSettings(): SystemSettings {
  const defaults: SystemSettings = {
    system_name: DEFAULT_BAZAAR_NAME,
    system_logo_url: null,
    system_logo_badge_url: null,
    group_avatar_url: null,
    team_avatar_url: null,
    ...DEFAULT_THEME_COLORS,
  };
  try {
    const serverSys =
      typeof window !== 'undefined' && window.__SERVER_SYSTEM_SETTINGS__
        ? window.__SERVER_SYSTEM_SETTINGS__
        : null;
    if (serverSys && typeof serverSys === 'object') {
      return {
        ...defaults,
        ...serverSys,
        ...resolveThemeColors(serverSys),
        system_name: serverSys.system_name?.trim() || defaults.system_name,
      };
    }
    const raw = localStorage.getItem(CACHED_SYSTEM_SETTINGS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<SystemSettings>;
    return {
      ...defaults,
      ...parsed,
      ...resolveThemeColors(parsed),
      system_name: parsed.system_name?.trim() || defaults.system_name,
    };
  } catch {
    return defaults;
  }
}

function saveCachedSystemSettings(next: SystemSettings): void {
  try {
    localStorage.setItem(CACHED_SYSTEM_SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

function getAlertDismissKeys(n: LiveNotification): string[] {
  const keys = [`id:${n.id}`];
  if (n.ref_id !== undefined && n.ref_id !== null) {
    if (n.kind === 'LOW_STOCK') {
      keys.push(`low:${n.ref_id}:${n.created_at}`);
    } else {
      keys.push(`ref:${n.kind}:${n.ref_id}`);
    }
  }
  return keys;
}

function loadDismissedAlertKeys(userId: number): Set<string> {
  try {
    const raw = localStorage.getItem(getDismissedStorageKey(userId));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((item): item is string => typeof item === 'string'));
    }
  } catch {
    // ignore storage parse failure
  }
  return new Set();
}

function saveDismissedAlertKeys(userId: number, keys: Set<string>): void {
  try {
    const arr = Array.from(keys);
    const trimmed = arr.length > 400 ? arr.slice(arr.length - 400) : arr;
    localStorage.setItem(getDismissedStorageKey(userId), JSON.stringify(trimmed));
  } catch {
    // ignore storage quota errors
  }
}

function loadPendingDismissKeys(userId: number): string[] {
  try {
    const raw = localStorage.getItem(getPendingDismissStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    }
  } catch {
    // ignore
  }
  return [];
}

function savePendingDismissKeys(userId: number, keys: string[]): void {
  try {
    if (keys.length === 0) {
      localStorage.removeItem(getPendingDismissStorageKey(userId));
      return;
    }
    const deduped = Array.from(new Set(keys)).slice(-300);
    localStorage.setItem(getPendingDismissStorageKey(userId), JSON.stringify(deduped));
  } catch {
    // ignore
  }
}

export default function App() {
  const isOnline = useOnlineStatus();
  const [checkingBootstrap, setCheckingBootstrap] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [persistentDbConfigured, setPersistentDbConfigured] = useState(true);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [retryingOffline, setRetryingOffline] = useState(false);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<TabId>('pos');
  const [inventorySubTab, setInventorySubTab] = useState<'products' | 'stocktaking' | 'best_sellers'>('products');
  const [invoicesSubTab, setInvoicesSubTab] = useState<'invoices' | 'supplier_invoices' | 'returns' | 'damage'>('invoices');
  const [openReturnSignal, setOpenReturnSignal] = useState(0);
  const [openDamageSignal, setOpenDamageSignal] = useState(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);

  // Live synced state
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [products, setProducts] = useState<(ProductAdmin | ProductSeller)[]>([]);
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [suppliersData, setSuppliersData] = useState<SuppliersDashboardData | null>(null);
  const [nextInvoiceNumber, setNextInvoiceNumber] = useState<number>(1001);
  const [nextProductSku, setNextProductSku] = useState<string>('CB-0001');
  const [stocktaking, setStocktaking] = useState<StocktakingRow[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [returns, setReturns] = useState<ReturnRequest[]>([]);
  const [damageLogs, setDamageLogs] = useState<(DamageLogAdmin | DamageLogSeller)[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [users, setUsers] = useState<PublicUser[]>([]);

  const [notifications, setNotifications] = useState<LiveNotification[]>([]);
  const [chatUnread, setChatUnread] = useState<ChatUnreadSummary>({ total_unread: 0, group_unread: 0, by_peer: {} });
  const [unseenDamageCount, setUnseenDamageCount] = useState<number>(0);
  const [chatTargetRequest, setChatTargetRequest] = useState<{ peer: number | 'group'; seq: number } | null>(null);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermissionState()
  );
  const [enablingPush, setEnablingPush] = useState(false);
  const [bgPushConnected, setBgPushConnected] = useState<boolean | null>(null);
  const [bgPushNotice, setBgPushNotice] = useState<string | null>(null);
  const [testingBgPush, setTestingBgPush] = useState(false);
  const [showSoundSettings, setShowSoundSettings] = useState(false);
  const [notifConsentOpen, setNotifConsentOpen] = useState(false);
  const [userNotifChoice, setUserNotifChoiceState] = useState<'accepted' | 'declined' | null>(null);
  const [soundMode, setSoundMode] = useState<NotificationSoundMode>(() => getNotificationSoundMode());
  const [customAudioMeta, setCustomAudioMeta] = useState<CustomAudioMeta | null>(() => getCustomAudioMeta());
  const [isCustomAudioPlaying, setIsCustomAudioPlaying] = useState(false);
  const [avatarModalOpen, setAvatarModalOpen] = useState(false);
  const [avatarModalTarget, setAvatarModalTarget] = useState<AvatarModalTarget>('me');
  const [chatSettings, setChatSettings] = useState<ChatAvatarSettings>(() => {
    const cached = loadCachedSystemSettings();
    return {
      group_avatar_url: cached.group_avatar_url ?? cached.system_logo_url ?? null,
      team_avatar_url: cached.team_avatar_url ?? cached.system_logo_url ?? null,
    };
  });
  const [settingsHydrated, setSettingsHydrated] = useState<boolean>(() => hasCachedSystemSettingsInStorage());
  const [systemSettings, setSystemSettings] = useState<SystemSettings>(() => loadCachedSystemSettings());
  const systemBrandingRef = useRef<{
    systemName: string;
    systemLogoUrl: string | null;
    systemLogoBadgeUrl: string | null;
  }>({
    systemName: DEFAULT_BAZAAR_NAME,
    systemLogoUrl: null,
    systemLogoBadgeUrl: null,
  });
  const [toasts, setToasts] = useState<LiveNotification[]>([]);
  const [appUpdate, setAppUpdate] = useState<AppUpdateState>(() => getAppUpdateState());
  const [syncSignal, setSyncSignal] = useState(0);
  const [chatSignal, setChatSignal] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const notifContainerRef = useRef<HTMLDivElement | null>(null);
  const knownNotifIdsRef = useRef<Set<string>>(new Set());
  const dismissedAlertsRef = useRef<{ userId: number | null; keys: Set<string> }>({
    userId: null,
    keys: new Set(),
  });
  const alertsInitializedRef = useRef<boolean>(false);

  useEffect(() => {
    const resolvedName = systemSettings.system_name?.trim() || DEFAULT_BAZAAR_NAME;
    setActiveBazaarName(resolvedName);
    const resolvedTheme = applySystemThemeColors(systemSettings);
    const resolvedLogo = systemSettings.system_logo_url ?? null;
    const resolvedBadge = resolvedLogo ? (systemSettings.system_logo_badge_url ?? null) : null;
    systemBrandingRef.current = {
      systemName: resolvedName,
      systemLogoUrl: resolvedLogo,
      systemLogoBadgeUrl: resolvedBadge,
    };
    if (settingsHydrated) {
      syncDocumentBrandingMeta(resolvedName);
    }

    const iconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (iconLink) {
      if (resolvedLogo) {
        iconLink.removeAttribute('type');
        iconLink.href = resolvedLogo;
      } else if (settingsHydrated) {
        iconLink.type = 'image/svg+xml';
        iconLink.href = '/icon.svg';
      }
    }

    const appleIconLink = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
    if (appleIconLink) {
      if (resolvedLogo) {
        appleIconLink.href = resolvedLogo;
      } else if (settingsHydrated) {
        appleIconLink.href = '/apple-touch-icon.png';
      }
    }

    if (resolvedLogo) {
      void cacheLogoDataUrlFromUrl(resolvedLogo);
    } else if (settingsHydrated) {
      clearCachedLogoDataUrl();
    }

    const manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (manifestLink && settingsHydrated) {
      const versionKey = `${resolvedName}|${resolvedLogo || 'default'}|${resolvedBadge || 'none'}|${resolvedTheme.theme_primary_color}|${resolvedTheme.theme_bg_color}`;
      manifestLink.href = `/api/manifest.webmanifest?v=${encodeURIComponent(versionKey)}`;
    }

    void precacheNotificationBranding(systemBrandingRef.current);
  }, [
    systemSettings.system_name,
    systemSettings.system_logo_url,
    systemSettings.system_logo_badge_url,
    systemSettings.theme_primary_color,
    systemSettings.theme_accent_color,
    systemSettings.theme_bg_color,
    systemSettings.invoice_primary_color,
    systemSettings.invoice_accent_color,
    settingsHydrated,
  ]);

  const fetchSystemSettings = useCallback(async () => {
    try {
      const sys = await apiFetch<SystemSettings>('/api/system/settings');
      setSystemSettings(sys);
      setActiveBazaarName(sys.system_name);
      syncDocumentBrandingMeta(sys.system_name);
      setSettingsHydrated(true);
      saveCachedSystemSettings(sys);
      if (sys.system_logo_url) {
        void cacheLogoDataUrlFromUrl(sys.system_logo_url);
      } else {
        clearCachedLogoDataUrl();
      }
      setChatSettings({
        group_avatar_url: sys.group_avatar_url ?? sys.system_logo_url ?? null,
        team_avatar_url: sys.team_avatar_url ?? sys.system_logo_url ?? null,
      });
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    return subscribeAppUpdate(setAppUpdate);
  }, []);

  useEffect(() => {
    if (!appUpdate.justUpdated) return;
    const timer = window.setTimeout(() => {
      clearJustUpdatedBanner();
    }, 6500);
    return () => window.clearTimeout(timer);
  }, [appUpdate.justUpdated]);

  useEffect(() => {
    if (!appUpdate.updateAvailable || !appUpdate.targetBuildId) return;
    if (getNotificationPermissionState() !== 'granted') return;
    const targetId = appUpdate.targetBuildId;
    const notifiedKey = 'cb_notified_update_build_id';
    try {
      if (localStorage.getItem(notifiedKey) === targetId) {
        return;
      }
    } catch {
      // ignore storage errors
    }

    let cancelled = false;
    const brandName = systemBrandingRef.current.systemName || systemSettings.system_name || 'التطبيق';
    void showOsNotification(
      {
        id: `app-update-${targetId}`,
        kind: 'APP_UPDATE',
        title: `تحديث جديد متاح — ${brandName}`,
        message: 'اضغط هنا لتثبيت النسخة الجديدة مع الاحتفاظ بجميع بياناتك وتسجيل دخولك كما هي.',
        created_at: new Date().toISOString(),
      },
      undefined,
      systemBrandingRef.current
    ).then((shown) => {
      if (cancelled || !shown) return;
      try {
        localStorage.setItem(notifiedKey, targetId);
      } catch {
        // ignore storage errors
      }
    });
    return () => {
      cancelled = true;
    };
  }, [appUpdate.updateAvailable, appUpdate.targetBuildId, systemSettings.system_name]);

  const getDefaultTabForUser = useCallback((u: PublicUser): TabId => {
    if (u.role === 'SUPER_ADMIN' || u.role === 'ADMIN') return 'dashboard';
    if (u.custom_permissions.can_sell) return 'pos';
    if (u.custom_permissions.can_view_stock) return 'inventory';
    if (u.custom_permissions.can_request_return || u.custom_permissions.can_report_damage) return 'returns_damage';
    if (u.custom_permissions.can_use_notes_chat) return 'notes_chat';
    return 'pos';
  }, []);

  const checkBootstrapStatus = useCallback(async () => {
    setBootstrapError(null);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setNeedsBootstrap(false);
      setBootstrapError('لا يوجد اتصال بالإنترنت');
      setCheckingBootstrap(false);
      return;
    }
    try {
      const savedToken = getAuthToken();
      const bootstrapPromise = apiFetch<{
        needsBootstrap: boolean;
        persistentDbConfigured?: boolean;
      }>('/api/auth/bootstrap-status');
      const settingsPromise = fetchSystemSettings();
      const mePromise = savedToken
        ? apiFetch<{ user: PublicUser }>('/api/auth/me', {
            skipUnauthorizedHandler: true,
          }).catch(() => null)
        : Promise.resolve(null);

      const [res, , me] = await Promise.all([bootstrapPromise, settingsPromise, mePromise]);
      const needsBoot = Boolean(res.needsBootstrap);
      setNeedsBootstrap(needsBoot);
      setPersistentDbConfigured(res.persistentDbConfigured !== false);

      if (needsBoot) {
        setAuthToken(null);
      } else if (savedToken) {
        if (me?.user) {
          setToken(savedToken);
          setUser(me.user);
          setActiveTab(getDefaultTabForUser(me.user));
        } else {
          setAuthToken(null);
        }
      }
    } catch (err) {
      setNeedsBootstrap(false);
      setBootstrapError(
        err instanceof Error ? err.message : 'تعذر الاتصال بالخادم، يرجى التحقق من اتصال الإنترنت'
      );
    } finally {
      setCheckingBootstrap(false);
    }
  }, [fetchSystemSettings, getDefaultTabForUser]);

  useEffect(() => {
    void checkBootstrapStatus();
  }, [checkBootstrapStatus]);

  useEffect(() => {
    if (isOnline && !user && (bootstrapError || !checkingBootstrap)) {
      if (bootstrapError) {
        void checkBootstrapStatus();
      }
    }
  }, [isOnline, user, bootstrapError, checkingBootstrap, checkBootstrapStatus]);

  const isAdmin = user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN';

  const ensureAdminBadgeSynced = useCallback(async (): Promise<SystemSettings | null> => {
    const logoUrl = systemSettings.system_logo_url;
    const badgeUrl = systemSettings.system_logo_badge_url;
    if (!isAdmin || !token || !logoUrl || badgeUrl) return null;
    try {
      const badgeBlob = await buildBadgeBlobFromUrl(logoUrl);
      if (!badgeBlob) return null;
      const fd = new FormData();
      fd.append('logo_badge', badgeBlob, 'system-logo-badge.png');
      fd.append('for_logo_url', logoUrl);
      const updated = await apiFetch<SystemSettings>('/api/system/settings/logo-badge', {
        method: 'POST',
        body: fd,
      });
      setSystemSettings(updated);
      return updated;
    } catch {
      return null;
    }
  }, [isAdmin, token, systemSettings.system_logo_url, systemSettings.system_logo_badge_url]);

  useEffect(() => {
    const logoUrl = systemSettings.system_logo_url;
    const badgeUrl = systemSettings.system_logo_badge_url;
    if (!isAdmin || !token || !logoUrl || badgeUrl) return;
    const sessionKey = `cb_badge_sync_v3_${logoUrl}`;
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(sessionKey)) {
        return;
      }
    } catch {
      // ignore
    }
    let cancelled = false;
    void ensureAdminBadgeSynced().then((updated) => {
      if (!cancelled && updated?.system_logo_badge_url) {
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(sessionKey, '1');
          }
        } catch {
          // ignore
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isAdmin, token, systemSettings.system_logo_url, systemSettings.system_logo_badge_url, ensureAdminBadgeSynced]);

  const presentLiveNotifications = useCallback(
    (incoming: LiveNotification[], currentUser: PublicUser, opts?: { skipSound?: boolean; forceBanner?: boolean }) => {
      if (incoming.length === 0) return;
      const choice = getUserNotifChoice(currentUser.id);
      const osAllowed = getNotificationPermissionState() === 'granted';
      const isAppVisible = typeof document !== 'undefined' && document.visibilityState === 'visible';

      const showInAppFallback = () => {
        const addedIds = new Set(incoming.slice(0, 3).map((x) => x.id));
        setToasts((prev) => {
          const merged = [...incoming, ...prev];
          const seen = new Set<string>();
          return merged
            .filter((item) => {
              if (seen.has(item.id)) return false;
              seen.add(item.id);
              return true;
            })
            .slice(0, 3);
        });
        setTimeout(() => {
          setToasts((prev) => prev.filter((t) => !addedIds.has(t.id)));
        }, 7500);
      };

      // Always show a floating in-app banner when the user is inside the app (MIUI/Android often suppresses
      // foreground OS heads-up popups) or when OS notifications are inactive.
      if (!osAllowed || isAppVisible || opts?.forceBanner) {
        if (choice !== 'declined' || opts?.forceBanner) {
          showInAppFallback();
        }
      }

      if (!opts?.skipSound && (choice === 'accepted' || (osAllowed && choice !== 'declined'))) {
        void showOsNotificationsBatch(incoming, undefined, systemBrandingRef.current).then((shown) => {
          if (!shown && !opts?.forceBanner && !isAppVisible) {
            showInAppFallback();
          }
        });
      }
    },
    []
  );

  const getDismissedKeySet = useCallback((userId: number): Set<string> => {
    if (dismissedAlertsRef.current.userId !== userId) {
      dismissedAlertsRef.current = {
        userId,
        keys: loadDismissedAlertKeys(userId),
      };
    }
    return dismissedAlertsRef.current.keys;
  }, []);

  const isAlertDismissed = useCallback(
    (n: LiveNotification, userId: number): boolean => {
      const dismissedSet = getDismissedKeySet(userId);
      return getAlertDismissKeys(n).some((k) => dismissedSet.has(k));
    },
    [getDismissedKeySet]
  );

  const flushPendingDismissals = useCallback(async (userId: number) => {
    const pending = loadPendingDismissKeys(userId);
    if (pending.length === 0) return;
    try {
      await apiFetch('/api/alerts/dismiss', {
        method: 'POST',
        body: JSON.stringify({ keys: pending }),
        keepalive: true,
      });
      savePendingDismissKeys(userId, []);
    } catch {
      // keep queued for next online sync
    }
  }, []);

  const dismissAlertItems = useCallback(
    (items: LiveNotification[], userId: number) => {
      if (items.length === 0) return;
      const dismissedSet = getDismissedKeySet(userId);
      const removedIds = new Set<string>();
      const removedRefKeys = new Set<string>();
      const keysToPersist: string[] = [];
      for (const item of items) {
        removedIds.add(item.id);
        for (const k of getAlertDismissKeys(item)) {
          dismissedSet.add(k);
          removedRefKeys.add(k);
          keysToPersist.push(k);
        }
      }
      saveDismissedAlertKeys(userId, dismissedSet);
      setNotifications((prev) =>
        prev.filter(
          (x) => !removedIds.has(x.id) && !getAlertDismissKeys(x).some((k) => removedRefKeys.has(k))
        )
      );
      setToasts((prev) =>
        prev.filter(
          (x) => !removedIds.has(x.id) && !getAlertDismissKeys(x).some((k) => removedRefKeys.has(k))
        )
      );

      const dedupedKeys = Array.from(new Set(keysToPersist));
      if (dedupedKeys.length > 0) {
        void apiFetch('/api/alerts/dismiss', {
          method: 'POST',
          body: JSON.stringify({ keys: dedupedKeys }),
          keepalive: true,
        }).catch(() => {
          const existingPending = loadPendingDismissKeys(userId);
          savePendingDismissKeys(userId, [...existingPending, ...dedupedKeys]);
        });
      }
    },
    [getDismissedKeySet]
  );

  const applyAlertsPayload = useCallback((r: AlertsResponse, currentUser: PublicUser): LiveNotification[] => {
    setChatUnread(r.chat_unread ?? { total_unread: 0, group_unread: 0, by_peer: {} });
    setUnseenDamageCount(r.unseen_damage_count ?? 0);
    const incomingAlerts = (r.alerts ?? []).filter((item) => !isAlertDismissed(item, currentUser.id));

    setNotifications((prev) => {
      const livePushOnly = prev.filter(
        (n) =>
          !n.id.startsWith('active-') &&
          !n.id.startsWith('act-') &&
          !isAlertDismissed(n, currentUser.id)
      );
      const merged = [...incomingAlerts, ...livePushOnly];
      const seen = new Set<string>();
      return merged
        .filter((item) => {
          if (seen.has(item.id)) return false;
          seen.add(item.id);
          return true;
        })
        .slice(0, 35);
    });

    if (!alertsInitializedRef.current) {
      const persisted = loadPresentedNotifState(currentUser.id);
      for (const id of persisted.ids) {
        knownNotifIdsRef.current.add(id);
      }
      const recentThresholdMs = Date.now() - 10 * 60 * 1000;
      const newlyArrived = incomingAlerts.filter((a) => {
        if (knownNotifIdsRef.current.has(a.id)) return false;
        if (persisted.hasHistory) return true;
        const ts = Date.parse(a.created_at);
        return !Number.isNaN(ts) && ts >= recentThresholdMs;
      });
      for (const a of incomingAlerts) {
        knownNotifIdsRef.current.add(a.id);
      }
      savePresentedNotifIds(currentUser.id, knownNotifIdsRef.current);
      alertsInitializedRef.current = true;
      return newlyArrived;
    }

    const newlyArrived = incomingAlerts.filter((a) => !knownNotifIdsRef.current.has(a.id));
    if (newlyArrived.length > 0) {
      for (const a of newlyArrived) {
        knownNotifIdsRef.current.add(a.id);
      }
      if (knownNotifIdsRef.current.size > 500) {
        const recentIds = incomingAlerts.map((a) => a.id);
        knownNotifIdsRef.current = new Set(recentIds);
      }
      savePresentedNotifIds(currentUser.id, knownNotifIdsRef.current);
    }
    return newlyArrived;
  }, [isAlertDismissed]);

  const loadAllData = useCallback(
    async (currentUser: PublicUser, scopes?: string[]) => {
      const admin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'ADMIN';
      const should = (s: string) => !scopes || scopes.includes(s);

      const tasks: Promise<void>[] = [];

      if (
        should('products') &&
        (admin ||
          currentUser.custom_permissions.can_view_stock ||
          currentUser.custom_permissions.can_sell ||
          currentUser.custom_permissions.can_report_damage ||
          currentUser.custom_permissions.can_request_return)
      ) {
        tasks.push(
          apiFetch<{ products: (ProductAdmin | ProductSeller)[]; next_invoice_number?: number; next_product_sku?: string }>('/api/products')
            .then((r) => {
              setProducts(r.products);
              if (r.next_invoice_number) setNextInvoiceNumber(r.next_invoice_number);
              if (r.next_product_sku) setNextProductSku(r.next_product_sku);
            })
            .catch(() => {})
        );
      }
      if (should('categories') || should('products')) {
        tasks.push(
          apiFetch<{ categories: CategoryItem[] }>('/api/categories')
            .then((r) => setCategories(r.categories ?? []))
            .catch(() => {})
        );
      }
      if (admin && should('suppliers')) {
        tasks.push(
          apiFetch<SuppliersDashboardData>('/api/suppliers')
            .then((r) => setSuppliersData(r))
            .catch(() => {})
        );
      }
      if (should('invoices')) {
        tasks.push(
          apiFetch<{ invoices: Invoice[] }>('/api/invoices')
            .then((r) => setInvoices(r.invoices))
            .catch(() => {})
        );
      }
      if (should('returns') && (admin || currentUser.custom_permissions.can_request_return)) {
        tasks.push(
          apiFetch<{ returns: ReturnRequest[] }>('/api/returns')
            .then((r) => setReturns(r.returns))
            .catch(() => {})
        );
      }
      if (should('damage') && (admin || currentUser.custom_permissions.can_report_damage)) {
        tasks.push(
          apiFetch<{ damage_logs: (DamageLogAdmin | DamageLogSeller)[] }>('/api/damage-logs')
            .then((r) => setDamageLogs(r.damage_logs))
            .catch(() => {})
        );
      }
      if (should('notes') && (admin || currentUser.custom_permissions.can_use_notes_chat)) {
        tasks.push(
          apiFetch<{ notes: NoteItem[] }>('/api/notes')
            .then((r) => setNotes(r.notes))
            .catch(() => {})
        );
      }
      if (should('users') && (admin || currentUser.custom_permissions.can_use_notes_chat)) {
        tasks.push(
          apiFetch<{ users: PublicUser[] }>('/api/users')
            .then((r) => {
              setUsers(r.users);
              const refreshedSelf = r.users.find((u) => u.id === currentUser.id);
              if (refreshedSelf) {
                setUser((prev) =>
                  prev && prev.id === refreshedSelf.id
                    ? {
                        ...prev,
                        avatar_url: refreshedSelf.avatar_url ?? null,
                        job_title: refreshedSelf.job_title ?? null,
                        ...(refreshedSelf.has_salary !== undefined ? { has_salary: refreshedSelf.has_salary } : {}),
                        ...(refreshedSelf.has_commission !== undefined ? { has_commission: refreshedSelf.has_commission } : {}),
                      }
                    : prev
                );
              }
            })
            .catch(() => {})
        );
      }
      if (admin && should('dashboard')) {
        tasks.push(
          apiFetch<DashboardData>('/api/dashboard')
            .then((r) => setDashboard(r))
            .catch(() => {})
        );
      }
      if (admin && should('stocktaking')) {
        tasks.push(
          apiFetch<{ rows: StocktakingRow[] }>('/api/stocktaking')
            .then((r) => setStocktaking(r.rows))
            .catch(() => {})
        );
      }
      if (!scopes || should('system_settings') || should('chat_settings') || should('chat')) {
        tasks.push(fetchSystemSettings());
      }
      if (!scopes || scopes.some((s) => ['products', 'returns', 'notes', 'damage', 'chat', 'alerts'].includes(s))) {
        tasks.push(
          flushPendingDismissals(currentUser.id)
            .then(() => apiFetch<AlertsResponse>('/api/alerts'))
            .then((r) => {
              const newlyArrived = applyAlertsPayload(r, currentUser);
              if (newlyArrived.length > 0) {
                presentLiveNotifications(newlyArrived, currentUser);
              }
            })
            .catch(() => {})
        );
      }

      await Promise.all(tasks);
    },
    [applyAlertsPayload, fetchSystemSettings, flushPendingDismissals, presentLiveNotifications]
  );

  const handleAuthenticated = (authedUser: PublicUser, issuedToken: string) => {
    knownNotifIdsRef.current.clear();
    dismissedAlertsRef.current = { userId: null, keys: new Set() };
    alertsInitializedRef.current = false;
    clearShownOsTags();
    setNotificationSoundUser(authedUser.id);
    setNeedsBootstrap(false);
    setSessionNotice(null);
    setAuthToken(issuedToken);
    setToken(issuedToken);
    setUser(authedUser);
    setActiveTab(getDefaultTabForUser(authedUser));
    setInventorySubTab('products');
    setInvoicesSubTab('invoices');
    setGlobalSearch('');
    setMobileMenuOpen(false);
    setNotifOpen(false);
    setShowSoundSettings(false);
    setAvatarModalOpen(false);
  };

  const handleLogout = useCallback((notice?: string) => {
    const activeToken = getAuthToken();
    if (activeToken) {
      void unsubscribePushSubscription(activeToken);
    }
    knownNotifIdsRef.current.clear();
    dismissedAlertsRef.current = { userId: null, keys: new Set() };
    alertsInitializedRef.current = false;
    clearShownOsTags();
    setNotificationSoundUser(null);
    setAuthToken(null);
    setToken(null);
    setUser(null);
    setSessionNotice(typeof notice === 'string' ? notice : null);
    setActiveTab('pos');
    setInventorySubTab('products');
    setInvoicesSubTab('invoices');
    setGlobalSearch('');
    setMobileMenuOpen(false);
    setDashboard(null);
    setProducts([]);
    setCategories([]);
    setSuppliersData(null);
    setInvoices([]);
    setReturns([]);
    setDamageLogs([]);
    setNotes([]);
    setUsers([]);
    setStocktaking([]);
    setNotifications([]);
    setToasts([]);
    setShowSoundSettings(false);
    setBgPushConnected(null);
    setBgPushNotice(null);
    setTestingBgPush(false);
    setNotifConsentOpen(false);
    setUserNotifChoiceState(null);
    setNotifOpen(false);
    setAvatarModalOpen(false);
    setChatUnread({ total_unread: 0, group_unread: 0, by_peer: {} });
    setUnseenDamageCount(0);
    setChatTargetRequest(null);
    setChatSettings({ group_avatar_url: null, team_avatar_url: null });
    void checkBootstrapStatus();
  }, [checkBootstrapStatus]);

  useEffect(() => {
    setUnauthorizedHandler((msg) => {
      handleLogout(msg);
    });
    return () => {
      setUnauthorizedHandler(null);
    };
  }, [handleLogout]);

  useEffect(() => {
    const handleFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        if (target.type === 'checkbox' || target.type === 'radio' || target.disabled) return;
        setTimeout(() => {
          target.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }, 220);
      }
    };
    document.addEventListener('focusin', handleFocusIn);
    return () => document.removeEventListener('focusin', handleFocusIn);
  }, []);

  useEffect(() => {
    if (!user || !token) return;
    void loadAllData(user);

    let closedByUser = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let wsOpened = false;
    let failedInitialAttempts = 0;

    const connectWs = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        wsOpened = true;
        failedInitialAttempts = 0;
        ws.send(JSON.stringify({ type: 'auth', token }));
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as {
            type?: string;
            scopes?: string[];
            notification?: LiveNotification;
          };
          if (msg.type === 'sync' && Array.isArray(msg.scopes)) {
            void loadAllData(user, msg.scopes);
            if (
              msg.scopes.includes('reports') ||
              msg.scopes.includes('invoices') ||
              msg.scopes.includes('returns') ||
              msg.scopes.includes('damage') ||
              msg.scopes.includes('stocktaking') ||
              msg.scopes.includes('exchange_rates') ||
              msg.scopes.includes('expenses')
            ) {
              setSyncSignal((n) => n + 1);
            }
            if (msg.scopes.includes('chat')) {
              setChatSignal((n) => n + 1);
            }
          } else if (msg.type === 'notification' && msg.notification) {
            const notif = msg.notification;
            if (isAlertDismissed(notif, user.id) || knownNotifIdsRef.current.has(notif.id)) {
              return;
            }
            knownNotifIdsRef.current.add(notif.id);
            savePresentedNotifIds(user.id, knownNotifIdsRef.current);
            setNotifications((prev) => [notif, ...prev.filter((x) => x.id !== notif.id)].slice(0, 35));
            presentLiveNotifications([notif], user);
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = (event) => {
        if (event.code === 4001) {
          handleLogout('انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول');
          return;
        }
        if (!wsOpened) {
          failedInitialAttempts += 1;
          // Serverless hosts like Vercel do not support stateful WebSockets; fall back to HTTP polling quietly.
          if (failedInitialAttempts >= 2) {
            return;
          }
        }
        if (!closedByUser) {
          reconnectTimer = setTimeout(connectWs, 2500);
        }
      };
    };

    connectWs();

    return () => {
      closedByUser = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [user, token, loadAllData, handleLogout, presentLiveNotifications, isAlertDismissed]);

  useEffect(() => {
    if (!notifOpen) return;
    const handleOutsidePointerDown = (e: PointerEvent) => {
      const container = notifContainerRef.current;
      if (!container) return;
      if (e.target instanceof Node && !container.contains(e.target)) {
        setNotifOpen(false);
      }
    };
    const handleEscapeKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNotifOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    document.addEventListener('keydown', handleEscapeKey);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
      document.removeEventListener('keydown', handleEscapeKey);
    };
  }, [notifOpen]);

  // Reliable fallback polling & tab wake-up sync so Admin & team never miss sales/returns/damage even if WebSocket drops or is unsupported
  useEffect(() => {
    if (!user || !token) return;
    let cancelled = false;
    let inFlight = false;
    let pollTick = 0;

    const pollAlertsAndSync = async () => {
      if (cancelled || inFlight) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      inFlight = true;
      pollTick += 1;
      try {
        await flushPendingDismissals(user.id);
        const res = await apiFetch<AlertsResponse>('/api/alerts');
        if (cancelled) return;
        const newlyArrived = applyAlertsPayload(res, user);
        if (newlyArrived.length > 0) {
          presentLiveNotifications(newlyArrived, user);
          const scopesToRefresh = new Set<string>();
          let bumpSync = false;
          let bumpChat = false;

          for (const item of newlyArrived) {
            if (item.kind === 'SALE') {
              scopesToRefresh.add('invoices');
              scopesToRefresh.add('products');
              scopesToRefresh.add('dashboard');
              bumpSync = true;
            } else if (
              item.kind === 'RETURN_REQUEST' ||
              item.kind === 'RETURN_APPROVED' ||
              item.kind === 'RETURN_REJECTED' ||
              item.kind === 'RETURN_COMPLETED'
            ) {
              scopesToRefresh.add('returns');
              scopesToRefresh.add('invoices');
              scopesToRefresh.add('products');
              scopesToRefresh.add('dashboard');
              bumpSync = true;
            } else if (item.kind === 'DAMAGE') {
              scopesToRefresh.add('damage');
              scopesToRefresh.add('products');
              scopesToRefresh.add('dashboard');
              bumpSync = true;
            } else if (item.kind === 'LOW_STOCK') {
              scopesToRefresh.add('products');
              scopesToRefresh.add('dashboard');
            } else if (item.kind === 'NOTE') {
              scopesToRefresh.add('notes');
            } else if (item.kind === 'CHAT') {
              bumpChat = true;
            }
          }

          if (scopesToRefresh.size > 0) {
            void loadAllData(user, Array.from(scopesToRefresh));
          }
          if (bumpSync) {
            setSyncSignal((n) => n + 1);
          }
          if (bumpChat) {
            setChatSignal((n) => n + 1);
          }
        } else if (wsRef.current?.readyState !== WebSocket.OPEN && pollTick % 6 === 0) {
          void loadAllData(user, ['products', 'invoices', 'returns', 'notes', 'dashboard']);
        }
      } catch {
        // ignore transient poll errors
      } finally {
        inFlight = false;
      }
    };

    const intervalId = window.setInterval(() => {
      void pollAlertsAndSync();
    }, 2000);

    const onWindowFocus = () => {
      void pollAlertsAndSync();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void pollAlertsAndSync();
      }
    };

    const onOnlineSync = () => {
      void loadAllData(user);
    };

    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('online', onOnlineSync);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onWindowFocus);
      window.removeEventListener('online', onOnlineSync);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [user, token, applyAlertsPayload, flushPendingDismissals, presentLiveNotifications, loadAllData]);

  const handleAcknowledgeNote = async (noteId: number) => {
    if (!user) return;
    try {
      await apiFetch(`/api/notes/${noteId}/read`, { method: 'POST' });
      await loadAllData(user, ['notes', 'alerts']);
    } catch {
      // ignore
    }
  };

  const handleMarkDamageSeen = useCallback(async () => {
    if (!user || !isAdmin) return;
    try {
      await apiFetch('/api/damage-logs/mark-seen', { method: 'POST' });
      await loadAllData(user, ['alerts']);
    } catch {
      // ignore
    }
  }, [user, isAdmin, loadAllData]);

  const unreadAdminNotes = useMemo(() => {
    if (!user || isAdmin) return [];
    return notes.filter(
      (n) =>
        (n.author_role === 'SUPER_ADMIN' || n.author_role === 'ADMIN') &&
        !n.read_by_current_user &&
        (n.target_user_id === null || n.target_user_id === user.id)
    );
  }, [notes, user, isAdmin]);

  const unreadNotesCount = useMemo(() => {
    if (!user) return 0;
    if (isAdmin) {
      return notes.filter((n) => n.author_id !== user.id && !n.read_by_current_user).length;
    }
    return unreadAdminNotes.length;
  }, [notes, user, isAdmin, unreadAdminNotes.length]);

  const searchResults = useMemo(() => {
    const q = globalSearch.trim();
    if (!q) return { products: [], invoices: [] };
    const matchedProducts = products
      .filter((p) => matchesSearch(q, p.name, p.sku, p.barcode, p.category || 'عام'))
      .slice(0, 8);
    const matchedInvoices = invoices
      .filter((inv) =>
        matchesSearch(
          q,
          inv.invoice_number,
          `#${inv.invoice_number}`,
          inv.seller_name,
          inv.currency_name,
          inv.currency_symbol,
          inv.status_label,
          inv.items.map((it) => it.product_name_snapshot),
          inv.return_reasons
        )
      )
      .slice(0, 8);
    return { products: matchedProducts, invoices: matchedInvoices };
  }, [globalSearch, products, invoices]);

  const pendingReturnsCount = useMemo(
    () => returns.filter((r) => r.status === 'PENDING' || (r.status === 'APPROVED' && !isAdmin)).length,
    [returns, isAdmin]
  );

  const notesChatBadge = unreadNotesCount + (chatUnread?.total_unread ?? 0);
  const invoicesBadge = pendingReturnsCount + (isAdmin ? unseenDamageCount : 0);
  const orderedSuppliersBadge = suppliersData?.totals.ordered_shipments_count ?? 0;

  const navItems = useMemo(() => {
    if (!user) return [];
    if (isAdmin) {
      return [
        { id: 'dashboard' as TabId, label: 'لوحة التحكم', icon: LayoutDashboard, badge: 0 },
        { id: 'pos' as TabId, label: 'شاشة البيع السريع', icon: ShoppingCart, badge: 0 },
        { id: 'inventory' as TabId, label: 'الأصناف والمخزون', icon: Package, badge: 0 },
        { id: 'stocktaking' as TabId, label: 'الجرد الشامل', icon: ClipboardList, badge: 0 },
        { id: 'suppliers' as TabId, label: 'الموردين والتجار', icon: Truck, badge: orderedSuppliersBadge },
        { id: 'invoices' as TabId, label: 'الفواتير والاسترجاع والهالك', icon: FileText, badge: invoicesBadge },
        { id: 'reports' as TabId, label: 'التقرير اليومي والعمولات', icon: BarChart3, badge: 0 },
        { id: 'notes_chat' as TabId, label: 'الملاحظات والدردشة الفورية', icon: MessageSquare, badge: notesChatBadge },
        { id: 'users' as TabId, label: 'الحسابات والصلاحيات', icon: Users, badge: 0 },
        { id: 'settings' as TabId, label: 'إعدادات النظام', icon: Settings, badge: 0 },
      ];
    }
    const items: Array<{ id: TabId; label: string; icon: typeof ShoppingCart; badge: number }> = [];
    if (user.custom_permissions.can_sell) {
      items.push({ id: 'pos', label: 'شاشة البيع السريع', icon: ShoppingCart, badge: 0 });
    }
    if (user.custom_permissions.can_view_stock) {
      items.push({ id: 'inventory', label: 'المخزون الحالي', icon: Package, badge: 0 });
    }
    if (user.custom_permissions.can_request_return || user.custom_permissions.can_report_damage) {
      items.push({ id: 'returns_damage', label: 'المرتجعات والهالك', icon: RotateCcw, badge: pendingReturnsCount });
    }
    if (user.custom_permissions.can_sell) {
      items.push({ id: 'today_sales', label: 'تاريخ مبيعات اليوم', icon: Clock, badge: 0 });
    }
    if (user.custom_permissions.can_use_notes_chat) {
      items.push({ id: 'notes_chat', label: 'الملاحظات والدردشة الفورية', icon: MessageSquare, badge: notesChatBadge });
    }
    return items;
  }, [user, isAdmin, invoicesBadge, pendingReturnsCount, notesChatBadge, orderedSuppliersBadge]);

  useEffect(() => {
    if (!user || navItems.length === 0) return;
    if (!navItems.some((item) => item.id === activeTab)) {
      setActiveTab(getDefaultTabForUser(user));
    }
  }, [user, navItems, activeTab, getDefaultTabForUser]);

  const selectNavTab = (id: TabId) => {
    if (id === 'inventory') {
      setInventorySubTab('products');
    } else if (id === 'stocktaking') {
      setInventorySubTab('stocktaking');
    } else if (id === 'today_sales') {
      setInvoicesSubTab('invoices');
    } else if (id === 'returns_damage') {
      setInvoicesSubTab(user?.custom_permissions.can_request_return ? 'returns' : 'damage');
    }
    setActiveTab(id);
    setMobileMenuOpen(false);
  };

  const handleNotificationClick = useCallback(
    (n: LiveNotification) => {
      setNotifOpen(false);
      setMobileMenuOpen(false);
      if (n.kind === 'APP_UPDATE') {
        restoreUpdateBanner();
        void checkForAppUpdate();
        return;
      }

      if (user) {
        dismissAlertItems([n], user.id);
      } else {
        setNotifications((prev) => prev.filter((x) => x.id !== n.id));
        setToasts((prev) => prev.filter((t) => t.id !== n.id));
      }

      if (n.kind === 'CHAT') {
        if (n.peer_id !== undefined) {
          setChatTargetRequest((prev) => ({ peer: n.peer_id!, seq: (prev?.seq ?? 0) + 1 }));
        }
        setActiveTab('notes_chat');
        return;
      }

      if (n.kind === 'NOTE') {
        setActiveTab('notes_chat');
        return;
      }

      if (n.kind === 'DAMAGE') {
        setInvoicesSubTab('damage');
        setActiveTab(isAdmin ? 'invoices' : 'returns_damage');
        return;
      }

      if (n.kind === 'SALE') {
        setInvoicesSubTab('invoices');
        setActiveTab(isAdmin ? 'invoices' : user?.custom_permissions.can_sell ? 'today_sales' : 'pos');
        return;
      }

      if (
        n.kind === 'RETURN_REQUEST' ||
        n.kind === 'RETURN_APPROVED' ||
        n.kind === 'RETURN_REJECTED' ||
        n.kind === 'RETURN_COMPLETED'
      ) {
        setInvoicesSubTab('returns');
        setActiveTab(isAdmin ? 'invoices' : 'returns_damage');
        return;
      }

      if (n.kind === 'LOW_STOCK') {
        setInventorySubTab('products');
        setActiveTab(
          isAdmin || user?.custom_permissions.can_view_stock
            ? 'inventory'
            : user?.custom_permissions.can_sell
              ? 'pos'
              : 'notes_chat'
        );
      }
    },
    [isAdmin, user, dismissAlertItems]
  );

  // Sync Web Push subscription automatically when already granted & handle OS notification deep-links
  useEffect(() => {
    if (!user || !token) return;
    let active = true;
    const refreshPushSync = async () => {
      const perm = getNotificationPermissionState();
      if (!active) return;
      setNotifPermission(perm);
      const userChoice = getUserNotifChoice(user.id);
      if (perm === 'granted' && userChoice !== 'declined') {
        const res = await syncPushSubscription(2);
        if (!active) return;
        setBgPushConnected(res.subscribed);
        if (res.subscribed) {
          setBgPushNotice(null);
        } else if (res.reason) {
          setBgPushNotice(res.reason);
        }
      } else if (perm !== 'granted') {
        setBgPushConnected(false);
      }
    };

    void refreshPushSync();

    const onSwControllerChange = () => {
      void refreshPushSync();
    };
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', onSwControllerChange);
    }
    const onFocusOrOnlineSync = () => {
      if (getNotificationPermissionState() === 'granted' && getUserNotifChoice(user.id) !== 'declined') {
        void refreshPushSync();
      }
    };
    const onVisibilitySync = () => {
      if (document.visibilityState === 'visible') {
        onFocusOrOnlineSync();
      }
    };
    const heartbeat = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) {
        onFocusOrOnlineSync();
      }
    }, 5 * 60 * 1000);
    window.addEventListener('focus', onFocusOrOnlineSync);
    window.addEventListener('online', onFocusOrOnlineSync);
    document.addEventListener('visibilitychange', onVisibilitySync);

    const params = new URLSearchParams(window.location.search);
    const notifKind = params.get('notifKind') as LiveNotification['kind'] | null;
    const peerParam = params.get('peerId');
    if (notifKind) {
      const peerVal: number | 'group' | undefined =
        peerParam === 'group'
          ? 'group'
          : peerParam && !Number.isNaN(Number(peerParam))
            ? Number(peerParam)
            : undefined;
      handleNotificationClick({
        id: `url-${Date.now()}`,
        kind: notifKind,
        title: '',
        message: '',
        created_at: new Date().toISOString(),
        peer_id: peerVal,
      });
      const cleanParams = new URLSearchParams(window.location.search);
      cleanParams.delete('notifKind');
      cleanParams.delete('peerId');
      const cleanQs = cleanParams.toString();
      window.history.replaceState({}, '', cleanQs ? `${window.location.pathname}?${cleanQs}` : window.location.pathname);
    }

    return () => {
      active = false;
      window.clearInterval(heartbeat);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', onSwControllerChange);
      }
      window.removeEventListener('focus', onFocusOrOnlineSync);
      window.removeEventListener('online', onFocusOrOnlineSync);
      document.removeEventListener('visibilitychange', onVisibilitySync);
    };
  }, [user, token, handleNotificationClick]);

  useEffect(() => {
    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'NOTIFICATION_CLICK' && event.data.notification) {
        handleNotificationClick(event.data.notification as LiveNotification);
      }
    };
    const onCustomNotifClick = (event: Event) => {
      const detail = (event as CustomEvent<LiveNotification>).detail;
      if (detail) handleNotificationClick(detail);
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
    }
    window.addEventListener('cb-notif-click', onCustomNotifClick);
    return () => {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
      window.removeEventListener('cb-notif-click', onCustomNotifClick);
    };
  }, [handleNotificationClick]);

  useEffect(() => {
    return subscribeCustomAudioPlaying(setIsCustomAudioPlaying);
  }, []);

  useEffect(() => {
    if (!user) {
      setNotifConsentOpen(false);
      setUserNotifChoiceState(null);
      return;
    }
    const perm = getNotificationPermissionState();
    setNotifPermission(perm);
    const existingChoice = getUserNotifChoice(user.id);

    // Automatically activate floating & device notifications whenever permission is already granted
    if (perm === 'granted' && existingChoice !== 'declined') {
      if (existingChoice !== 'accepted') {
        setUserNotifChoice(user.id, 'accepted');
      }
      setUserNotifChoiceState('accepted');
      setNotifConsentOpen(false);
      return;
    }

    setUserNotifChoiceState(existingChoice);

    if (existingChoice === null && perm === 'default') {
      setNotifConsentOpen(true);
      return;
    }

    if (existingChoice === 'accepted' && perm === 'default') {
      setNotifConsentOpen(true);
      return;
    }

    setNotifConsentOpen(false);
  }, [user]);

  useEffect(() => {
    const uid = user?.id ?? null;
    setNotificationSoundUser(uid);
    setSoundMode(getNotificationSoundMode(uid));
    setCustomAudioMeta(getCustomAudioMeta(uid));
    void preloadCustomNotificationAudio(uid);
  }, [user?.id]);

  useEffect(() => {
    if (!user) return;
    const unlockOnGesture = () => {
      unlockNotificationAudio();
    };
    window.addEventListener('pointerdown', unlockOnGesture, { passive: true });
    window.addEventListener('keydown', unlockOnGesture);
    return () => {
      window.removeEventListener('pointerdown', unlockOnGesture);
      window.removeEventListener('keydown', unlockOnGesture);
    };
  }, [user]);

  const handleChangeSoundMode = (nextMode: NotificationSoundMode) => {
    setSoundMode(nextMode);
    setNotificationSoundMode(nextMode, user?.id ?? null);
  };

  const handleUploadCustomAudio = async (file: File) => {
    unlockNotificationAudio();
    const meta = await saveCustomNotificationAudio(file, user?.id ?? null);
    setCustomAudioMeta(meta);
    setSoundMode('custom');
    void playCustomNotificationAudio(5000);
  };

  const handleClearCustomAudio = async () => {
    await clearCustomNotificationAudio(user?.id ?? null);
    setCustomAudioMeta(null);
    setSoundMode(getNotificationSoundMode(user?.id ?? null));
  };

  const handleEnableOsNotifications = async (playConfirmation = true) => {
    unlockNotificationAudio();
    if (user) {
      setUserNotifChoice(user.id, 'accepted');
      setUserNotifChoiceState('accepted');
    }
    setEnablingPush(true);
    try {
      const result = await requestAndSubscribePush();
      setNotifPermission(result.permission);
      setBgPushConnected(result.subscribed);
      setBgPushNotice(
        result.subscribed
          ? 'تم ربط هذا الجهاز بإشعارات الخلفية بنجاح.'
          : result.reason || 'تعذر ربط إشعارات الخلفية على هذا الجهاز حالياً.'
      );
      if (result.permission === 'granted') {
        setToasts([]);
      }
      const brandName = systemBrandingRef.current.systemName;
      const welcomeNotif: LiveNotification = {
        id: `welcome-notif-${Date.now()}`,
        kind: 'NOTE',
        title: `تم تفعيل الإشعارات — ${brandName}`,
        message: 'ستصلك إشعارات الدردشة والملاحظات والمبيعات والهالك والاسترجاع على شاشة الهاتف وبصوت الجهاز.',
        created_at: new Date().toISOString(),
      };
      if (isAdmin && systemSettings.system_logo_url && !systemSettings.system_logo_badge_url) {
        const updated = await ensureAdminBadgeSynced();
        if (updated?.system_logo_badge_url) {
          systemBrandingRef.current = {
            ...systemBrandingRef.current,
            systemLogoBadgeUrl: updated.system_logo_badge_url,
          };
        }
      }
      if (playConfirmation && user) {
        if (result.subscribed) {
          try {
            const pushRes = await apiFetch<{ sent: number }>('/api/push/test', {
              method: 'POST',
              body: JSON.stringify({ delaySeconds: 0 }),
            });
            if (!pushRes.sent) {
              void showOsNotification(welcomeNotif, undefined, systemBrandingRef.current);
            }
          } catch {
            void showOsNotification(welcomeNotif, undefined, systemBrandingRef.current);
          }
        } else if (result.permission === 'granted') {
          void showOsNotification(welcomeNotif, undefined, systemBrandingRef.current);
        } else {
          presentLiveNotifications([welcomeNotif], user, { skipSound: true, forceBanner: true });
        }
      }
    } finally {
      setEnablingPush(false);
    }
  };

  const handleAcceptConsentPrompt = async () => {
    unlockNotificationAudio();
    setNotifConsentOpen(false);
    await handleEnableOsNotifications(true);
  };

  const handleDeclineConsentPrompt = () => {
    if (user) {
      setUserNotifChoice(user.id, 'declined');
      setUserNotifChoiceState('declined');
    }
    setNotifConsentOpen(false);
  };

  if (checkingBootstrap) {
    const brandTitle = settingsHydrated ? (systemSettings.system_name?.trim() || DEFAULT_BAZAAR_NAME) : '';
    return (
      <div className="min-h-[100dvh] bg-[#F6F5F0] flex flex-col items-center justify-center gap-3 p-6 text-center">
        <BrandLogo
          logoUrl={systemSettings.system_logo_url}
          alt={brandTitle}
          allowDynamicFallback={!settingsHydrated}
          className="w-14 h-14 rounded-2xl bg-[#132238] border border-[#C89B3C]/50 text-[#E5BD67] shadow-md"
          iconClassName="w-6 h-6"
        />
        {brandTitle && <div className="text-sm font-bold text-[#132238]">{brandTitle}</div>}
        <div className="text-xs text-slate-500">جاري تجهيز التطبيق...</div>
      </div>
    );
  }

  if (!user) {
    if (!isOnline || Boolean(bootstrapError)) {
      return (
        <>
          <OfflineScreen
            systemName={systemSettings.system_name}
            systemLogoUrl={systemSettings.system_logo_url}
            allowDynamicIconFallback={!settingsHydrated}
            retrying={retryingOffline}
            onRetry={async () => {
              setRetryingOffline(true);
              try {
                await checkBootstrapStatus();
              } finally {
                setRetryingOffline(false);
              }
            }}
          />
          <AppUpdateOverlays
            state={appUpdate}
            systemName={systemSettings.system_name}
            systemLogoUrl={systemSettings.system_logo_url}
            allowDynamicIconFallback={!settingsHydrated}
            onApply={() => void applyAppUpdate()}
            onDismissBanner={dismissUpdateBanner}
            onClearJustUpdated={clearJustUpdatedBanner}
          />
        </>
      );
    }

    return (
      <>
        <AuthScreen
          needsBootstrap={needsBootstrap}
          persistentDbConfigured={persistentDbConfigured}
          bootstrapError={bootstrapError}
          sessionNotice={sessionNotice}
          systemName={systemSettings.system_name}
          systemLogoUrl={systemSettings.system_logo_url}
          allowDynamicIconFallback={!settingsHydrated}
          onRetryStatus={checkBootstrapStatus}
          onAuthenticated={handleAuthenticated}
        />
        <AppUpdateOverlays
          state={appUpdate}
          systemName={systemSettings.system_name}
          systemLogoUrl={systemSettings.system_logo_url}
          allowDynamicIconFallback={!settingsHydrated}
          onApply={() => void applyAppUpdate()}
          onDismissBanner={dismissUpdateBanner}
          onClearJustUpdated={clearJustUpdatedBanner}
        />
      </>
    );
  }

  const todayFormatted = new Date().toLocaleDateString('ar-EG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const roleLabel = getUserRoleDisplay(user);

  const isInvoicesSection = activeTab === 'invoices' || activeTab === 'today_sales' || activeTab === 'returns_damage';
  const isInventorySection = activeTab === 'inventory' || activeTab === 'stocktaking';

  const breadcrumbMap: Record<TabId, string> = {
    dashboard: 'لوحة التحكم > الرئيسية',
    pos: 'نقاط البيع > شاشة البيع السريع (الكاشير)',
    inventory: 'إدارة المخزون > الأصناف والمخزون',
    stocktaking: 'إدارة المخزون > الجرد الشامل',
    suppliers: 'إدارة المشتريات > الموردين والتجار وحركة البضائع',
    invoices: 'العمليات > الفواتير والاسترجاع والهالك',
    today_sales: 'المبيعات > تاريخ مبيعات اليوم',
    returns_damage: 'العمليات > المرتجعات والهالك',
    reports: 'التقارير > التقرير اليومي والعمولات',
    notes_chat: 'التواصل > الملاحظات والدردشة الفورية',
    users: 'الإدارة > الحسابات والصلاحيات',
    settings: 'الإدارة > إعدادات النظام',
  };

  return (
    <div className="min-h-[100dvh] bg-[#F6F5F0] flex overflow-x-clip">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-64 bg-[#132238] text-white flex-col justify-between shrink-0 lg:sticky lg:top-0 lg:h-[100dvh] lg:overflow-y-auto overscroll-contain">
        <div>
          <div className="px-5 py-6 border-b border-white/10 flex items-center gap-3">
            <BrandLogo
              logoUrl={systemSettings.system_logo_url}
              alt={systemSettings.system_name}
              allowDynamicFallback={!settingsHydrated}
              className="w-10 h-10 rounded-lg bg-[#C89B3C]/20 border border-[#C89B3C]/40 text-[#E5BD67] shrink-0"
              iconClassName="w-5 h-5"
            />
            <div className="min-w-0">
              <div className="text-base font-bold truncate">{systemSettings.system_name || DEFAULT_BAZAAR_NAME}</div>
              <div className="text-[11px] text-slate-300 truncate">نظام إدارة المبيعات والمخزون</div>
            </div>
          </div>

          <nav className="p-3 space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectNavTab(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                    active ? 'bg-[#C89B3C] text-[#132238] font-bold' : 'text-slate-200 hover:bg-white/10'
                  }`}
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold font-mono-num shrink-0 ${
                        active ? 'bg-[#132238] text-white' : 'bg-[#C89B3C] text-[#132238]'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-white/10 space-y-3">
          <button
            type="button"
            onClick={() => {
              setAvatarModalTarget('me');
              setAvatarModalOpen(true);
            }}
            className="w-full flex items-center gap-2.5 text-right rounded-lg p-1.5 hover:bg-white/10 transition-colors cursor-pointer"
            title="تغيير صورة الحساب"
          >
            <UserAvatar
              name={user.name}
              avatarUrl={user.avatar_url}
              size="sm"
              hasChatAlert={(chatUnread?.total_unread ?? 0) > 0}
              hasNoteAlert={unreadNotesCount > 0}
              badgeCount={notesChatBadge}
            />
            <div className="text-xs min-w-0 flex-1">
              <div className="font-bold text-white truncate">{user.name}</div>
              <div className="text-slate-400 truncate">{roleLabel} · تغيير الصورة</div>
            </div>
          </button>
          <PWAInstallButton variant="sidebar" systemName={systemSettings.system_name} />
          <DesktopDownloadButton variant="sidebar" systemName={systemSettings.system_name} />
          <button
            type="button"
            onClick={() => handleLogout()}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            تسجيل الخروج
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-72 max-w-[85vw] bg-[#132238] text-white flex flex-col justify-between p-4 pb-[max(1rem,env(safe-area-inset-bottom))] overflow-y-auto overscroll-contain">
            <div>
              <div className="flex items-center justify-between gap-2 pb-4 border-b border-white/10">
                <div className="flex items-center gap-2.5 min-w-0">
                  <BrandLogo
                    logoUrl={systemSettings.system_logo_url}
                    alt={systemSettings.system_name}
                    allowDynamicFallback={!settingsHydrated}
                    className="w-8 h-8 rounded-lg bg-[#C89B3C]/20 border border-[#C89B3C]/40 text-[#E5BD67] shrink-0"
                    iconClassName="w-4 h-4"
                  />
                  <span className="font-bold text-base truncate">{systemSettings.system_name || DEFAULT_BAZAAR_NAME}</span>
                </div>
                <button onClick={() => setMobileMenuOpen(false)} className="text-slate-300 p-1 shrink-0">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="mt-4 space-y-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => selectNavTab(item.id)}
                      className={`w-full flex items-center justify-between gap-2 px-3.5 py-3 rounded-lg text-sm font-medium cursor-pointer ${
                        active ? 'bg-[#C89B3C] text-[#132238] font-bold' : 'text-slate-200 hover:bg-white/10'
                      }`}
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge > 0 && (
                        <span
                          className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold font-mono-num shrink-0 ${
                            active ? 'bg-[#132238] text-white' : 'bg-[#C89B3C] text-[#132238]'
                          }`}
                        >
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>
            <div className="pt-4 space-y-2.5 border-t border-white/10 mt-4">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setAvatarModalTarget('me');
                  setAvatarModalOpen(true);
                }}
                className="w-full flex items-center gap-2.5 text-right rounded-lg p-1.5 hover:bg-white/10 transition-colors cursor-pointer"
              >
                <UserAvatar
                  name={user.name}
                  avatarUrl={user.avatar_url}
                  size="sm"
                  hasChatAlert={(chatUnread?.total_unread ?? 0) > 0}
                  hasNoteAlert={unreadNotesCount > 0}
                  badgeCount={notesChatBadge}
                />
                <div className="text-xs min-w-0 flex-1">
                  <div className="font-bold text-white truncate">{user.name}</div>
                  <div className="text-slate-400 truncate">{roleLabel} · تغيير الصورة</div>
                </div>
              </button>
              <PWAInstallButton variant="sidebar" systemName={systemSettings.system_name} />
              <DesktopDownloadButton variant="sidebar" systemName={systemSettings.system_name} />
              <button
                type="button"
                onClick={() => handleLogout()}
                className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-white/10 text-xs font-semibold text-white cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                تسجيل الخروج
              </button>
            </div>
          </div>
          <div className="flex-1 bg-black/40" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Header */}
        <header className="bg-white border-b border-[#E5E1D8] px-3 sm:px-4 lg:px-6 py-2.5 sm:py-3 flex items-center justify-between gap-2 sm:gap-3 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-[#E5E1D8] text-[#132238] shrink-0"
              aria-label="القائمة"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm font-bold text-[#132238] truncate">
              {navItems.find((n) => n.id === activeTab)?.label ?? (systemSettings.system_name || DEFAULT_BAZAAR_NAME)}
            </div>
            <span className="hidden xl:inline text-slate-300">|</span>
            <span className="hidden xl:inline text-xs text-slate-500 whitespace-nowrap">{todayFormatted}</span>
          </div>

          {/* Desktop Global Search Bar */}
          <div className="relative hidden md:block flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={globalSearch}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
              onChange={(e) => setGlobalSearch(e.target.value)}
              placeholder="بحث عن منتج، كود، باركود، أو رقم فاتورة..."
              className="w-full pr-9 pl-8 py-1.5 bg-[#FAF8F3] border border-[#E5E1D8] rounded-lg text-xs text-[#132238] focus:outline-none focus:border-[#132238]"
            />
            {globalSearch && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setGlobalSearch('')}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#132238] p-0.5 cursor-pointer"
                aria-label="مسح البحث"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            {searchFocused && globalSearch.trim().length > 0 && (
              <div className="absolute right-0 left-0 mt-1.5 bg-white border border-[#E5E1D8] rounded-xl shadow-lg z-40 overflow-hidden max-h-80 overflow-y-auto">
                {searchResults.products.length === 0 && searchResults.invoices.length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-500">لا توجد نتائج مطابقة</div>
                ) : (
                  <div className="divide-y divide-[#F0EDE6]">
                    {searchResults.products.map((p) => (
                      <button
                        key={`sp-${p.id}`}
                        type="button"
                        onMouseDown={() => {
                          setGlobalSearch('');
                          setInventorySubTab('products');
                          setActiveTab(isAdmin ? 'inventory' : 'pos');
                        }}
                        className="w-full text-right px-3.5 py-2.5 hover:bg-[#FAF8F3] flex items-center justify-between gap-2 text-xs cursor-pointer"
                      >
                        <span className="font-semibold text-[#132238] truncate">
                          صنف: {p.name}{' '}
                          {(() => {
                            const code = getProductDisplayCode(p.sku, p.barcode);
                            return code ? `(${code})` : '';
                          })()}
                        </span>
                        <span className="font-mono-num text-slate-500 shrink-0">
                          {p.stock_quantity !== null ? `${p.stock_quantity} قطعة` : p.in_stock ? 'متوفر' : 'نفد'}
                        </span>
                      </button>
                    ))}
                    {searchResults.invoices.map((inv) => (
                      <button
                        key={`si-${inv.id}`}
                        type="button"
                        onMouseDown={() => {
                          setGlobalSearch('');
                          setInvoicesSubTab('invoices');
                          setActiveTab(isAdmin ? 'invoices' : 'today_sales');
                        }}
                        className="w-full text-right px-3.5 py-2.5 hover:bg-[#FAF8F3] flex items-center justify-between gap-2 text-xs cursor-pointer"
                      >
                        <span className="font-semibold text-[#132238] truncate">
                          فاتورة #{inv.invoice_number} — {inv.seller_name}
                        </span>
                        <span className="font-mono-num text-slate-600 shrink-0">
                          {inv.currency_name} · {formatMoney(inv.net_total, inv.currency_symbol)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <DesktopDownloadButton variant="header" systemName={systemSettings.system_name} />
            <PWAInstallButton variant="header" systemName={systemSettings.system_name} />

            {isAdmin && activeTab !== 'pos' && (
              <button
                type="button"
                onClick={() => setActiveTab('pos')}
                className="inline-flex items-center gap-1 px-2.5 sm:px-3 py-1.5 rounded-lg bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>فاتورة جديدة</span>
              </button>
            )}

            <div className="relative" ref={notifContainerRef}>
              <button
                type="button"
                onClick={() => {
                  const next = !notifOpen;
                  setNotifOpen(next);
                  if (next) void checkForAppUpdate();
                }}
                className="relative p-2 rounded-lg border border-[#E5E1D8] hover:border-[#C89B3C] text-[#132238] cursor-pointer"
                aria-label="الإشعارات"
              >
                <Bell className="w-4 h-4" />
                {notifications.length + (appUpdate.updateAvailable ? 1 : 0) > 0 && (
                  <span className="absolute -top-1 -left-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center font-mono-num">
                    {notifications.length + (appUpdate.updateAvailable ? 1 : 0)}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="fixed sm:absolute left-2 sm:left-0 top-14 sm:top-auto sm:mt-2 w-[min(22rem,calc(100vw-1rem))] max-h-[calc(100dvh-4.5rem)] flex flex-col bg-white border border-[#E5E1D8] rounded-2xl shadow-xl z-50 overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#E5E1D8] flex items-center justify-between gap-2 bg-[#FAF8F3]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-xs font-bold text-[#132238]">الإشعارات</span>
                      {notifications.length > 0 && (
                        <span className="text-[11px] font-semibold text-[#9A7222] font-mono-num">
                          · {notifications.length}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {notifications.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            if (user) {
                              dismissAlertItems(notifications, user.id);
                            }
                            setNotifications([]);
                            void apiFetch('/api/alerts/clear', { method: 'POST', keepalive: true }).catch(() => {});
                          }}
                          className="text-[11px] font-semibold text-slate-600 hover:text-[#132238] px-2 py-1 rounded-lg hover:bg-[#EDE9DF] transition-colors cursor-pointer"
                        >
                          مسح الكل
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowSoundSettings((v) => !v)}
                        className={`p-1.5 rounded-lg border transition-colors cursor-pointer ${
                          showSoundSettings
                            ? 'bg-[#132238] text-white border-[#132238]'
                            : 'bg-white text-[#132238] border-[#E5E1D8] hover:border-[#132238]'
                        }`}
                        title="إعدادات صوت الإشعارات"
                        aria-label="إعدادات صوت الإشعارات"
                      >
                        <Volume2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {(notifPermission === 'default' ||
                    (notifPermission !== 'granted' && userNotifChoice === 'declined')) && (
                    <div className="px-3.5 py-2.5 border-b border-[#E5E1D8] bg-[#FAF8F3]/70">
                      <button
                        type="button"
                        disabled={enablingPush}
                        onClick={() => void handleEnableOsNotifications(true)}
                        className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold disabled:opacity-60 cursor-pointer transition-colors"
                      >
                        <BellRing className="w-3.5 h-3.5 text-[#E5BD67]" />
                        <span>{enablingPush ? 'جاري التفعيل...' : 'تفعيل الإشعارات المنبثقة'}</span>
                      </button>
                    </div>
                  )}

                  {notifPermission === 'granted' && bgPushConnected === false && (
                    <div className="px-3.5 py-2.5 border-b border-amber-200 bg-amber-50 space-y-2">
                      <div className="text-[11px] font-semibold text-amber-900 leading-relaxed">
                        {bgPushNotice || 'إشعارات الخلفية غير مرتبطة بهذا الجهاز — أعد الربط لتصلك والتطبيق مغلق.'}
                      </div>
                      <button
                        type="button"
                        disabled={enablingPush}
                        onClick={() => void handleEnableOsNotifications(true)}
                        className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-[#132238] hover:bg-[#1C3150] text-white text-xs font-bold disabled:opacity-60 cursor-pointer transition-colors"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 text-[#E5BD67] ${enablingPush ? 'animate-spin' : ''}`} />
                        <span>{enablingPush ? 'جاري إعادة الربط...' : 'إعادة ربط إشعارات الخلفية'}</span>
                      </button>
                    </div>
                  )}

                  {showSoundSettings && (
                    <div className="px-3.5 pb-3 pt-1 border-b border-[#E5E1D8] bg-[#FAF8F3]/60 space-y-2">
                      <NotificationSoundControls
                        soundMode={soundMode}
                        customAudioMeta={customAudioMeta}
                        isCustomPlaying={isCustomAudioPlaying}
                        onChangeSoundMode={handleChangeSoundMode}
                        onUploadCustomAudio={handleUploadCustomAudio}
                        onClearCustomAudio={handleClearCustomAudio}
                      />
                      <div className="pt-2 border-t border-[#E5E1D8] space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-bold text-[#132238]">
                          <span>إشعارات الخلفية (والتطبيق مغلق)</span>
                          <span
                            className={`text-[10px] font-bold ${
                              bgPushConnected ? 'text-emerald-700' : 'text-amber-700'
                            }`}
                          >
                            {bgPushConnected ? 'مربوطة' : 'غير مربوطة'}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            disabled={enablingPush}
                            onClick={() => void handleEnableOsNotifications(false)}
                            className="px-2 py-1.5 rounded-lg border border-[#D8D3C8] bg-white hover:border-[#132238] text-[11px] font-semibold text-[#132238] disabled:opacity-60 cursor-pointer"
                          >
                            {enablingPush ? 'جاري الربط...' : 'إعادة ربط الجهاز'}
                          </button>
                          <button
                            type="button"
                            disabled={testingBgPush}
                            onClick={async () => {
                              setTestingBgPush(true);
                              setBgPushNotice('سيصل إشعار تجريبي خلال 5 ثوانٍ — أغلق التطبيق الآن للتأكد.');
                              try {
                                const res = await sendTestOsNotification(systemBrandingRef.current, 5);
                                setBgPushConnected(res.subscribed);
                                if (res.sentViaPush) {
                                  setBgPushNotice('تم إرسال إشعار الخلفية بنجاح إلى هاتفك.');
                                } else if (res.reason) {
                                  setBgPushNotice(res.reason);
                                }
                              } finally {
                                setTestingBgPush(false);
                              }
                            }}
                            className="px-2 py-1.5 rounded-lg bg-[#132238] hover:bg-[#1C3150] text-[11px] font-bold text-white disabled:opacity-60 cursor-pointer"
                          >
                            {testingBgPush ? 'جاري الإرسال...' : 'اختبار بعد 5 ثوانٍ'}
                          </button>
                        </div>
                        <div className="text-[10px] text-slate-600 leading-relaxed">
                          {bgPushNotice ||
                            'إن تأخرت الإشعارات والتطبيق مغلق، أوقف وضع توفير البطارية للمتصفح وفعّل الإشعارات من إعدادات الهاتف.'}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex-1 min-h-0 max-h-[55dvh] sm:max-h-80 overflow-y-auto overscroll-contain divide-y divide-[#F0EDE6]">
                    {appUpdate.updateAvailable && (
                      <div className="p-3.5 bg-[#132238] text-white space-y-2.5">
                        <div className="flex items-start gap-2.5">
                          <div className="w-8 h-8 rounded-xl bg-[#C89B3C]/20 border border-[#C89B3C]/50 flex items-center justify-center shrink-0 mt-0.5">
                            <RefreshCw className={`w-4 h-4 text-[#E5BD67] ${appUpdate.applying ? 'animate-spin' : ''}`} />
                          </div>
                          <div className="flex-1 min-w-0 space-y-0.5 text-xs">
                            <div className="font-extrabold text-[#E5BD67]">
                              يتوفر تحديث جديد للتطبيق
                            </div>
                            <div className="text-[11px] text-slate-200 leading-relaxed">
                              اضغط تحديث لتثبيت النسخة الجديدة مع الاحتفاظ بجميع بياناتك وتسجيل دخولك.
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={appUpdate.applying}
                          onClick={() => {
                            setNotifOpen(false);
                            void applyAppUpdate();
                          }}
                          className="w-full py-2 rounded-lg bg-[#C89B3C] hover:bg-[#b88d32] text-[#132238] text-xs font-extrabold disabled:opacity-70 cursor-pointer flex items-center justify-center gap-1.5"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${appUpdate.applying ? 'animate-spin' : ''}`} />
                          <span>{appUpdate.applying ? 'جاري تثبيت التحديث...' : 'تحديث الآن'}</span>
                        </button>
                      </div>
                    )}
                    {notifications.length === 0 && !appUpdate.updateAvailable ? (
                      <div className="py-8 px-4 text-center space-y-2">
                        <div className="w-10 h-10 mx-auto rounded-xl bg-[#FAF8F3] border border-[#E5E1D8] flex items-center justify-center text-slate-400">
                          <Bell className="w-4 h-4" />
                        </div>
                        <div className="text-xs font-medium text-slate-500">لا توجد إشعارات جديدة</div>
                      </div>
                    ) : (
                      notifications.map((n) => {
                        const kindIcon =
                          n.kind === 'CHAT' ? (
                            <MessageSquare className="w-4 h-4 text-[#132238]" />
                          ) : n.kind === 'SALE' ? (
                            <ShoppingCart className="w-4 h-4 text-emerald-700" />
                          ) : n.kind === 'DAMAGE' || n.kind === 'LOW_STOCK' ? (
                            <AlertTriangle className="w-4 h-4 text-amber-700" />
                          ) : n.kind === 'NOTE' ? (
                            <FileText className="w-4 h-4 text-[#132238]" />
                          ) : (
                            <RotateCcw className="w-4 h-4 text-[#9A7222]" />
                          );

                        return (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => handleNotificationClick(n)}
                            className="w-full text-right px-3.5 py-3 min-h-[56px] hover:bg-[#FAF8F3] active:bg-[#F3EFE5] transition-colors cursor-pointer flex items-start gap-3"
                          >
                            <div className="w-8 h-8 rounded-xl bg-[#FAF8F3] border border-[#E5E1D8] flex items-center justify-center shrink-0 mt-0.5">
                              {kindIcon}
                            </div>
                            <div className="flex-1 min-w-0 space-y-0.5 text-xs">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-bold text-[#132238] truncate">{n.title}</span>
                                <span className="text-[10px] text-slate-400 font-mono-num shrink-0">
                                  {formatTimeOnly(n.created_at)}
                                </span>
                              </div>
                              <div className="text-slate-600 line-clamp-2 leading-relaxed">{n.message}</div>
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setAvatarModalTarget('me');
                setAvatarModalOpen(true);
              }}
              className="flex items-center gap-2 rounded-lg p-1 hover:bg-[#FAF8F3] transition-colors cursor-pointer"
              title="صورة الحساب الشخصي"
            >
              <UserAvatar
                name={user.name}
                avatarUrl={user.avatar_url}
                size="sm"
                hasChatAlert={(chatUnread?.total_unread ?? 0) > 0}
                hasNoteAlert={unreadNotesCount > 0}
                badgeCount={notesChatBadge}
              />
              <div className="text-left hidden sm:block">
                <div className="text-xs font-bold text-[#132238]">{user.name}</div>
                <div className="text-[11px] text-slate-500">{roleLabel}</div>
              </div>
            </button>
          </div>
        </header>

        {/* Viewport Workspace */}
        <main className="flex-1 min-w-0 p-3 sm:p-4 lg:p-6 pb-[max(5rem,calc(env(safe-area-inset-bottom)+4rem))] lg:pb-6 max-w-[1440px] w-full mx-auto space-y-4">
          {!isOnline && (
            <OfflineBanner
              onRetry={() => void loadAllData(user)}
            />
          )}
          {/* Breadcrumb Trail (SRS Figures 1-4) */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span>{breadcrumbMap[activeTab]}</span>
            <span className="lg:hidden">{todayFormatted}</span>
          </div>

          {/* Mobile Search Bar (visible on mobile < md) */}
          <div className="relative md:hidden">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={globalSearch}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
              onChange={(e) => setGlobalSearch(e.target.value)}
              placeholder="بحث عن منتج، كود، باركود، أو رقم فاتورة..."
              className="w-full pr-9 pl-8 py-2 bg-white border border-[#E5E1D8] rounded-xl text-xs text-[#132238] focus:outline-none focus:border-[#132238]"
            />
            {globalSearch && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setGlobalSearch('')}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#132238] p-0.5 cursor-pointer"
                aria-label="مسح البحث"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            {searchFocused && globalSearch.trim().length > 0 && (
              <div className="absolute right-0 left-0 mt-1.5 bg-white border border-[#E5E1D8] rounded-xl shadow-lg z-40 overflow-hidden max-h-72 overflow-y-auto">
                {searchResults.products.length === 0 && searchResults.invoices.length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-500">لا توجد نتائج مطابقة</div>
                ) : (
                  <div className="divide-y divide-[#F0EDE6]">
                    {searchResults.products.map((p) => (
                      <button
                        key={`msp-${p.id}`}
                        type="button"
                        onMouseDown={() => {
                          setGlobalSearch('');
                          setInventorySubTab('products');
                          setActiveTab(isAdmin ? 'inventory' : 'pos');
                        }}
                        className="w-full text-right px-3.5 py-2.5 hover:bg-[#FAF8F3] flex items-center justify-between gap-2 text-xs cursor-pointer"
                      >
                        <span className="font-semibold text-[#132238] truncate">
                          صنف: {p.name}{' '}
                          {(() => {
                            const code = getProductDisplayCode(p.sku, p.barcode);
                            return code ? `(${code})` : '';
                          })()}
                        </span>
                        <span className="font-mono-num text-slate-500 shrink-0">
                          {p.stock_quantity !== null ? `${p.stock_quantity} قطعة` : p.in_stock ? 'متوفر' : 'نفد'}
                        </span>
                      </button>
                    ))}
                    {searchResults.invoices.map((inv) => (
                      <button
                        key={`msi-${inv.id}`}
                        type="button"
                        onMouseDown={() => {
                          setGlobalSearch('');
                          setInvoicesSubTab('invoices');
                          setActiveTab(isAdmin ? 'invoices' : 'today_sales');
                        }}
                        className="w-full text-right px-3.5 py-2.5 hover:bg-[#FAF8F3] flex items-center justify-between gap-2 text-xs cursor-pointer"
                      >
                        <span className="font-semibold text-[#132238] truncate">
                          فاتورة #{inv.invoice_number} — {inv.seller_name}
                        </span>
                        <span className="font-mono-num text-slate-600 shrink-0">
                          {inv.currency_name} · {formatMoney(inv.net_total, inv.currency_symbol)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Pinned Unread Admin Operational Notes Banner across ALL Seller screens (SRS 3.5) */}
          {!isAdmin && unreadAdminNotes.length > 0 && (
            <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-2.5">
              {unreadAdminNotes.map((n) => (
                <div key={n.id} className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-sm text-[#132238]">
                    <span className="font-bold">توجيه من الإدارة ({n.author_name}): </span>
                    <span>{n.content}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleAcknowledgeNote(n.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#132238] text-white text-xs font-semibold rounded-lg hover:bg-[#1C3150] cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Check className="w-3.5 h-3.5" />
                    تم الاطلاع
                  </button>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'dashboard' && isAdmin && (
            <DashboardView
              data={dashboard}
              loading={false}
              onNavigate={(tab) => {
                if (tab === 'returns') {
                  setInvoicesSubTab('returns');
                  setActiveTab('invoices');
                } else if (tab === 'stocktaking') {
                  setInventorySubTab('stocktaking');
                  setActiveTab('stocktaking');
                } else if (tab === 'best_sellers') {
                  setInventorySubTab('best_sellers');
                  setActiveTab('inventory');
                } else if (tab === 'inventory') {
                  setInventorySubTab('products');
                  setActiveTab('inventory');
                } else {
                  setActiveTab(tab as TabId);
                }
              }}
            />
          )}

          {activeTab === 'pos' && (
            <PosView
              user={user}
              bazaarName={systemSettings.system_name}
              products={products}
              nextInvoiceNumber={nextInvoiceNumber}
              onRefresh={() => loadAllData(user)}
              onOpenReturns={() => {
                setInvoicesSubTab('returns');
                setOpenReturnSignal((n) => n + 1);
                setActiveTab(isAdmin ? 'invoices' : 'returns_damage');
              }}
              onOpenDamage={() => {
                setInvoicesSubTab('damage');
                setOpenDamageSignal((n) => n + 1);
                setActiveTab(isAdmin ? 'invoices' : 'returns_damage');
              }}
            />
          )}

          {isInventorySection && (
            <InventoryView
              user={user}
              initialSubTab={inventorySubTab}
              products={products}
              categories={categories}
              nextProductSku={nextProductSku}
              stocktaking={stocktaking}
              returns={returns}
              damageLogs={damageLogs}
              syncSignal={syncSignal}
              onRefresh={() => loadAllData(user)}
            />
          )}

          {activeTab === 'suppliers' && isAdmin && (
            <SuppliersView
              data={suppliersData}
              products={products}
              categories={categories}
              onRefresh={() => loadAllData(user)}
            />
          )}

          {isInvoicesSection && (
            <InvoicesReturnsDamageView
              user={user}
              bazaarName={systemSettings.system_name}
              initialSubTab={invoicesSubTab}
              todayOnlyDefault={activeTab === 'today_sales'}
              openReturnSignal={openReturnSignal}
              openDamageSignal={openDamageSignal}
              invoices={invoices}
              supplierOrders={isAdmin ? (suppliersData?.orders ?? []) : []}
              returns={returns}
              damageLogs={damageLogs}
              products={products}
              unseenDamageCount={unseenDamageCount}
              onMarkDamageSeen={handleMarkDamageSeen}
              onRefresh={() => loadAllData(user)}
            />
          )}

          {activeTab === 'reports' && isAdmin && <ReportsView user={user} users={users} syncSignal={syncSignal} />}

          {activeTab === 'notes_chat' && (
            <NotesAndChatView
              user={user}
              users={users}
              notes={notes}
              onRefreshNotes={() => loadAllData(user, ['notes', 'alerts'])}
              chatSignal={chatSignal}
              chatUnread={chatUnread}
              unreadNotesCount={unreadNotesCount}
              targetPeerRequest={chatTargetRequest}
              onMessagesRead={() => loadAllData(user, ['alerts'])}
              chatSettings={chatSettings}
              onOpenAvatarSettings={(target = 'me') => {
                setAvatarModalTarget(target);
                setAvatarModalOpen(true);
              }}
            />
          )}

          {activeTab === 'users' && isAdmin && (
            <UsersView currentUser={user} users={users} onRefresh={() => loadAllData(user, ['users'])} />
          )}

          {activeTab === 'settings' && isAdmin && (
            <SystemSettingsView
              systemSettings={systemSettings}
              onSettingsUpdated={async (next) => {
                setActiveBazaarName(next.system_name);
                syncDocumentBrandingMeta(next.system_name);
                setSystemSettings(next);
                saveCachedSystemSettings(next);
                setChatSettings({
                  group_avatar_url: next.group_avatar_url ?? next.system_logo_url ?? null,
                  team_avatar_url: next.team_avatar_url ?? next.system_logo_url ?? null,
                });
              }}
              onFactoryResetComplete={async () => {
                const resetDefaults: SystemSettings = {
                  system_name: DEFAULT_BAZAAR_NAME,
                  system_logo_url: null,
                  system_logo_badge_url: null,
                  group_avatar_url: null,
                  team_avatar_url: null,
                  ...DEFAULT_THEME_COLORS,
                };
                setSystemSettings(resetDefaults);
                saveCachedSystemSettings(resetDefaults);
                applySystemThemeColors(resetDefaults);
                handleLogout('تم تصفير النظام وإعادة ضبطه بالكامل بنجاح. يمكنك الآن إنشاء حساب المدير الجديد.');
              }}
            />
          )}
        </main>
      </div>

      <AvatarSettingsModal
        user={user}
        open={avatarModalOpen}
        initialTarget={avatarModalTarget}
        chatSettings={chatSettings}
        onClose={() => setAvatarModalOpen(false)}
        onUpdated={async (updatedUser) => {
          setUser(updatedUser);
          await loadAllData(updatedUser, ['users', 'notes']);
        }}
        onChatSettingsUpdated={async (nextSettings) => {
          setChatSettings(nextSettings);
          setSystemSettings((prev) => ({
            ...prev,
            group_avatar_url: nextSettings.group_avatar_url ?? null,
            team_avatar_url: nextSettings.team_avatar_url ?? null,
          }));
          await loadAllData(user, ['system_settings', 'chat_settings', 'chat']);
        }}
      />

      <NotificationConsentModal
        open={notifConsentOpen}
        enabling={enablingPush}
        onAccept={handleAcceptConsentPrompt}
        onDecline={handleDeclineConsentPrompt}
      />

      {/* Live Floating Popup Notifications */}
      {(toasts.length > 0 || isCustomAudioPlaying) && (
        <div className="fixed top-16 left-3 right-3 sm:right-auto sm:left-4 sm:w-[24rem] z-[95] space-y-2 pointer-events-none">
          {isCustomAudioPlaying && (
            <div className="flex justify-end pointer-events-auto">
              <button
                type="button"
                onClick={() => stopCustomNotificationAudio()}
                className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold shadow cursor-pointer"
              >
                إيقاف صوت الإشعار
              </button>
            </div>
          )}
          {toasts.map((t) => (
            <div
              key={t.id}
              className="pointer-events-auto bg-[#132238] text-white border-2 border-[#C89B3C] rounded-2xl p-3.5 shadow-2xl flex items-start justify-between gap-3"
            >
              <BrandLogo
                logoUrl={systemSettings.system_logo_url}
                alt={systemSettings.system_name}
                allowDynamicFallback={!settingsHydrated}
                className="w-9 h-9 rounded-xl bg-[#C89B3C]/20 border border-[#C89B3C]/50 shrink-0 mt-0.5"
                fallbackIcon={<BellRing className="w-4 h-4 text-[#E5BD67]" />}
              />
              <button
                type="button"
                onClick={() => handleNotificationClick(t)}
                className="text-right text-xs space-y-1 flex-1 min-w-0 cursor-pointer"
              >
                <div className="font-bold text-[#E5BD67] truncate">{t.title}</div>
                <div className="text-slate-100 line-clamp-2 leading-relaxed">{t.message}</div>
                <div className="text-[10px] font-semibold text-[#E5BD67]/90">اضغط لفتح التفاصيل ←</div>
              </button>
              <button
                type="button"
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
                className="text-slate-300 hover:text-white cursor-pointer shrink-0 p-0.5"
                aria-label="إغلاق الإشعار"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      <AppUpdateOverlays
        state={appUpdate}
        systemName={systemSettings.system_name}
        systemLogoUrl={systemSettings.system_logo_url}
        allowDynamicIconFallback={!settingsHydrated}
        onApply={() => void applyAppUpdate()}
        onDismissBanner={dismissUpdateBanner}
        onClearJustUpdated={clearJustUpdatedBanner}
      />
    </div>
  );
}
