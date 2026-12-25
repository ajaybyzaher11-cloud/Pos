import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import * as webpush from 'web-push';
import { hashPassword, signToken, verifyPassword, verifyToken } from './auth.ts';
import {
  dbAll,
  dbGet,
  dbInsert,
  dbRun,
  ensureDbReady,
  generateProductBarcode,
  generateProductSku,
  getAvatarsDir,
  getChatUploadsDir,
  getDbStatus,
  getNextInvoiceNumber,
  getNextProductSku,
  isPostgres,
  parsePermissions,
  sqlGreatest,
  withTransaction,
} from './db.ts';
import {
  buildActiveAlertsForUser,
  buildBestSellersReport,
  buildDailyCommissionReport,
  buildDashboardData,
  buildStocktakingData,
  buildSuperAdminProfitSummary,
  buildSuppliersDashboardData,
  clearActivityAlertsForUser,
  dismissAlertKeysForUser,
  getUnreadChatSummary,
  getUnseenDamageCount,
  getUserById,
  insertActivityNotification,
  listAllChatThreadsForAdmin,
  listBazaarExpenses,
  listCategories,
  listChatMessages,
  listDamageLogs,
  listExchangeRates,
  listInvoices,
  listNotesForUser,
  listPairChatMessagesForAdmin,
  listProducts,
  listReturnRequests,
  toPublicUser,
} from './queries.ts';
import type { BestSellersPeriod, LiveNotification, SellerPermissions, SystemSettings, UserRole } from '../src/types.ts';

export interface AuthedRequest extends Request {
  authUser?: {
    id: number;
    name: string;
    username: string;
    role: UserRole;
    custom_permissions: SellerPermissions;
    commission_rate: number;
    is_active: boolean;
  };
}

export interface RealtimeClientMeta {
  userId: number;
  role: UserRole;
}

export interface RealtimeHooks {
  broadcastSync?: (scopes: string[], roles?: UserRole[], targetUserIds?: number[]) => void;
  sendWsNotification?: (
    notification: LiveNotification,
    filterFn: (meta: RealtimeClientMeta) => boolean
  ) => void;
  disconnectUser?: (userId: number) => void;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const realtimeHooks: RealtimeHooks = {};

export function setRealtimeHooks(hooks: RealtimeHooks): void {
  realtimeHooks.broadcastSync = hooks.broadcastSync;
  realtimeHooks.sendWsNotification = hooks.sendWsNotification;
  realtimeHooks.disconnectUser = hooks.disconnectUser;
}

function broadcastSync(scopes: string[], roles?: UserRole[], targetUserIds?: number[]): void {
  realtimeHooks.broadcastSync?.(scopes, roles, targetUserIds);
}

const asyncHandler =
  (fn: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void> | void) =>
  (req: AuthedRequest, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

let vapidInitPromise: Promise<{ publicKey: string; privateKey: string }> | null = null;

const VAPID_SUBJECT = process.env.VAPID_SUBJECT?.trim() || 'mailto:ajaybyzaher11@gmail.com';

async function ensureVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  if (!vapidInitPromise) {
    vapidInitPromise = (async () => {
      await ensureDbReady();
      const pubRow = await dbGet<{ value: string }>(
        "SELECT value FROM app_settings WHERE key = 'vapid_public_key'"
      );
      const privRow = await dbGet<{ value: string }>(
        "SELECT value FROM app_settings WHERE key = 'vapid_private_key'"
      );
      if (pubRow?.value && privRow?.value) {
        webpush.setVapidDetails(VAPID_SUBJECT, pubRow.value, privRow.value);
        return { publicKey: pubRow.value, privateKey: privRow.value };
      }
      const generated = webpush.generateVAPIDKeys();
      const now = new Date().toISOString();
      await dbRun(
        'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING',
        ['vapid_public_key', generated.publicKey, now]
      );
      await dbRun(
        'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING',
        ['vapid_private_key', generated.privateKey, now]
      );
      const finalPub = await dbGet<{ value: string }>(
        "SELECT value FROM app_settings WHERE key = 'vapid_public_key'"
      );
      const finalPriv = await dbGet<{ value: string }>(
        "SELECT value FROM app_settings WHERE key = 'vapid_private_key'"
      );
      const resolved = {
        publicKey: finalPub?.value || generated.publicKey,
        privateKey: finalPriv?.value || generated.privateKey,
      };
      webpush.setVapidDetails(VAPID_SUBJECT, resolved.publicKey, resolved.privateKey);
      return resolved;
    })().catch((err) => {
      vapidInitPromise = null;
      throw err;
    });
  }
  return vapidInitPromise;
}

function decodeOriginalFilename(rawName: string): string {
  if (!rawName) return 'attachment';
  if (/[\u0080-\u00ff]/.test(rawName) && !/[\u0600-\u06FF]/.test(rawName)) {
    try {
      const decoded = Buffer.from(rawName, 'latin1').toString('utf8');
      if (!decoded.includes('\ufffd')) return decoded;
    } catch {
      // fall through
    }
  }
  return rawName;
}

const chatUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB
  },
});

const ALLOWED_AVATAR_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const avatarUpload = multer({
  storage: multer.memoryStorage(),
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_AVATAR_MIME.has(file.mimetype)) {
      cb(new Error('INVALID_AVATAR_TYPE'));
      return;
    }
    cb(null, true);
  },
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB
  },
});

async function saveUploadedFileToDb(
  scope: 'avatar' | 'chat' | 'system_logo',
  fileKey: string,
  mimeType: string,
  originalName: string,
  buffer: Buffer
): Promise<void> {
  const now = new Date().toISOString();
  await dbRun(
    `INSERT INTO stored_files (file_key, scope, mime_type, original_name, size_bytes, data_base64, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(file_key) DO UPDATE SET
       scope = excluded.scope,
       mime_type = excluded.mime_type,
       original_name = excluded.original_name,
       size_bytes = excluded.size_bytes,
       data_base64 = excluded.data_base64,
       created_at = excluded.created_at`,
    [fileKey, scope, mimeType, originalName, buffer.length, buffer.toString('base64'), now]
  );
}

async function removeAvatarFile(avatarUrl: string | null | undefined): Promise<void> {
  if (!avatarUrl) return;
  if (!avatarUrl.startsWith('/api/avatars/') && !avatarUrl.startsWith('/api/system/logo/')) return;
  const safeKey = path.basename(avatarUrl);
  if (!safeKey || safeKey === '.' || safeKey === '..') return;
  await dbRun("DELETE FROM stored_files WHERE file_key = ? AND scope IN ('avatar', 'system_logo')", [safeKey]);
  const baseDir = path.resolve(getAvatarsDir());
  const fullPath = path.resolve(baseDir, safeKey);
  if (fullPath.startsWith(baseDir + path.sep) && fs.existsSync(fullPath)) {
    try {
      fs.unlinkSync(fullPath);
    } catch {
      // ignore
    }
  }
}

const DEFAULT_SYSTEM_NAME = 'إدارة المبيعات والمخزون';
const DEFAULT_THEME_COLORS = {
  theme_primary_color: '#132238',
  theme_accent_color: '#C89B3C',
  theme_bg_color: '#F6F5F0',
  invoice_primary_color: '#132238',
  invoice_accent_color: '#C89B3C',
} as const;

function normalizeHexColorInput(raw: unknown, fallback: string): string | null {
  if (raw === undefined || raw === null) return fallback;
  const trimmed = String(raw).trim();
  if (!trimmed) return fallback;
  if (!/^#[0-9a-fA-F]{6}$/.test(trimmed)) return null;
  return trimmed.toUpperCase();
}

async function getAppSetting(key: string): Promise<string | null> {
  const row = await dbGet<{ value?: string }>('SELECT value FROM app_settings WHERE key = ?', [key]);
  return row?.value ?? null;
}

async function setAppSetting(key: string, value: string | null): Promise<void> {
  if (value === null) {
    await dbRun('DELETE FROM app_settings WHERE key = ?', [key]);
    return;
  }
  const now = new Date().toISOString();
  await dbRun(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, value, now]
  );
}

async function getSystemSettings(): Promise<SystemSettings> {
  const rawName = (await getAppSetting('system_name'))?.trim() || '';
  const rawSystemLogo = await getAppSetting('system_logo_url');
  const rawSystemLogoBadge = await getAppSetting('system_logo_badge_url');
  const rawGroupAvatar = await getAppSetting('group_avatar_url');
  const rawTeamAvatar = await getAppSetting('team_avatar_url');

  const themePrimary =
    normalizeHexColorInput(await getAppSetting('theme_primary_color'), DEFAULT_THEME_COLORS.theme_primary_color) ??
    DEFAULT_THEME_COLORS.theme_primary_color;
  const themeAccent =
    normalizeHexColorInput(await getAppSetting('theme_accent_color'), DEFAULT_THEME_COLORS.theme_accent_color) ??
    DEFAULT_THEME_COLORS.theme_accent_color;
  const themeBg =
    normalizeHexColorInput(await getAppSetting('theme_bg_color'), DEFAULT_THEME_COLORS.theme_bg_color) ??
    DEFAULT_THEME_COLORS.theme_bg_color;
  const invoicePrimary =
    normalizeHexColorInput(await getAppSetting('invoice_primary_color'), themePrimary) ?? themePrimary;
  const invoiceAccent =
    normalizeHexColorInput(await getAppSetting('invoice_accent_color'), themeAccent) ?? themeAccent;

  const systemLogo = rawSystemLogo && rawSystemLogo.length > 0 ? rawSystemLogo : null;
  const systemLogoBadge =
    systemLogo && rawSystemLogoBadge && rawSystemLogoBadge.length > 0 ? rawSystemLogoBadge : null;
  const sharedGroupAvatar =
    rawGroupAvatar === null && rawTeamAvatar === null
      ? systemLogo
      : rawGroupAvatar && rawGroupAvatar.length > 0
        ? rawGroupAvatar
        : rawTeamAvatar && rawTeamAvatar.length > 0
          ? rawTeamAvatar
          : null;

  return {
    system_name: rawName || DEFAULT_SYSTEM_NAME,
    system_logo_url: systemLogo,
    system_logo_badge_url: systemLogoBadge,
    group_avatar_url: sharedGroupAvatar,
    team_avatar_url: sharedGroupAvatar,
    theme_primary_color: themePrimary,
    theme_accent_color: themeAccent,
    theme_bg_color: themeBg,
    invoice_primary_color: invoicePrimary,
    invoice_accent_color: invoiceAccent,
  };
}

async function cleanupUnreferencedBrandingUrls(candidateUrls: Array<string | null | undefined>): Promise<void> {
  const active = new Set(
    [
      await getAppSetting('system_logo_url'),
      await getAppSetting('system_logo_192_url'),
      await getAppSetting('system_logo_maskable_url'),
      await getAppSetting('system_logo_badge_url'),
      await getAppSetting('group_avatar_url'),
      await getAppSetting('team_avatar_url'),
    ].filter((u): u is string => Boolean(u && u.length > 0))
  );
  for (const url of new Set(candidateUrls)) {
    if (url && url.length > 0 && !active.has(url)) {
      await removeAvatarFile(url);
    }
  }
}

async function getChatAvatarSettings(): Promise<{ group_avatar_url: string | null; team_avatar_url: string | null }> {
  const sys = await getSystemSettings();
  return {
    group_avatar_url: sys.group_avatar_url,
    team_avatar_url: sys.team_avatar_url,
  };
}

function truncateUtf8(str: string, maxBytes: number): string {
  if (!str) return '';
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;
  let out = '';
  let used = 0;
  for (const ch of str) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (used + chBytes + 3 > maxBytes) {
      return `${out}...`;
    }
    out += ch;
    used += chBytes;
  }
  return out;
}

function buildWebPushPayload(
  notification: LiveNotification,
  systemName: string,
  resolvedIcon: string,
  resolvedBadge: string,
  hasCustomBadge: boolean,
  pushEventId?: string
): string {
  const safeBase = {
    ...notification,
    pushEventId: pushEventId || notification.id,
    brandName: truncateUtf8(systemName, 140),
    title: truncateUtf8(String(notification.title || systemName), 220),
    message: truncateUtf8(String(notification.message || ''), 1400),
    icon: resolvedIcon,
    badge: resolvedBadge,
    hasCustomBadge,
  };
  let serialized = JSON.stringify(safeBase);
  if (Buffer.byteLength(serialized, 'utf8') > 3400) {
    safeBase.message = truncateUtf8(safeBase.message, 500);
    safeBase.title = truncateUtf8(safeBase.title, 140);
    serialized = JSON.stringify(safeBase);
  }
  if (Buffer.byteLength(serialized, 'utf8') > 3600) {
    serialized = JSON.stringify({
      id: safeBase.id,
      pushEventId: safeBase.pushEventId,
      kind: safeBase.kind,
      title: truncateUtf8(safeBase.title, 120),
      message: truncateUtf8(safeBase.message, 280),
      peer_id: safeBase.peer_id ?? null,
      ref_id: safeBase.ref_id ?? null,
      created_at: safeBase.created_at,
      brandName: truncateUtf8(systemName, 100),
      icon: '/pwa-192x192.png',
      badge: '/notif-badge.png',
      hasCustomBadge: false,
    });
  }
  return serialized;
}

async function dispatchWebPush(
  notification: LiveNotification,
  filterFn: (meta: RealtimeClientMeta) => boolean,
  options?: { pushEventId?: string }
): Promise<{ sent: number; total: number; errors: string[] }> {
  const vapid = await ensureVapidKeys();
  const subs = await dbAll<{
    id: number;
    user_id: number;
    endpoint: string;
    p256dh: string;
    auth: string;
    role: UserRole;
  }>(
    `SELECT ps.id, ps.user_id, ps.endpoint, ps.p256dh, ps.auth, u.role
     FROM push_subscriptions ps
     JOIN users u ON u.id = ps.user_id
     WHERE u.is_active = 1`
  );

  const matching = subs.filter((s) => filterFn({ userId: s.user_id, role: s.role }));
  if (matching.length === 0) return { sent: 0, total: 0, errors: [] };

  const systemName = (await getAppSetting('system_name'))?.trim() || DEFAULT_SYSTEM_NAME;
  const systemLogo = await getAppSetting('system_logo_url');
  const systemLogoBadge = await getAppSetting('system_logo_badge_url');
  const resolvedIcon = systemLogo && systemLogo.length > 0 ? systemLogo : '/pwa-192x192.png';
  const resolvedBadge =
    systemLogo && systemLogo.length > 0
      ? systemLogoBadge && systemLogoBadge.length > 0
        ? systemLogoBadge
        : '/notif-badge.png'
      : '/notif-badge.png';
  const payloadStr = buildWebPushPayload(
    notification,
    systemName,
    resolvedIcon,
    resolvedBadge,
    Boolean(systemLogo && systemLogoBadge && systemLogoBadge.length > 0),
    options?.pushEventId
  );
  let sent = 0;
  const errors: string[] = [];

  await Promise.allSettled(
    matching.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payloadStr,
          {
            TTL: 86400,
            urgency: 'high',
            timeout: 5500,
            vapidDetails: {
              subject: VAPID_SUBJECT,
              publicKey: vapid.publicKey,
              privateKey: vapid.privateKey,
            },
          }
        );
        sent += 1;
      } catch (err: unknown) {
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? Number((err as { statusCode?: number }).statusCode)
            : 0;
        const bodyMsg =
          typeof err === 'object' && err !== null && 'body' in err
            ? String((err as { body?: string }).body || '').slice(0, 140)
            : err instanceof Error
              ? err.message
              : 'push_error';
        errors.push(`${statusCode || 'ERR'}: ${bodyMsg}`);
        console.error(`[web-push] sub=${sub.id} user=${sub.user_id} status=${statusCode} err=${bodyMsg}`);
        const isPermanentFailure =
          statusCode === 404 ||
          statusCode === 410 ||
          ((statusCode === 400 || statusCode === 401 || statusCode === 403) &&
            /vapid|mismatch|unsubscribed|expired|invalid.*registration|not.*registered/i.test(bodyMsg));
        if (isPermanentFailure) {
          await dbRun('DELETE FROM push_subscriptions WHERE id = ?', [sub.id]);
        }
      }
    })
  );

  return { sent, total: matching.length, errors };
}

async function sendNotification(
  notification: LiveNotification,
  filterFn: (meta: RealtimeClientMeta) => boolean,
  options?: { pushEventId?: string }
): Promise<void> {
  realtimeHooks.sendWsNotification?.(notification, filterFn);
  await Promise.race([
    dispatchWebPush(notification, filterFn, options).catch((err) => {
      console.error('[web-push] dispatch failed:', err instanceof Error ? err.message : err);
      return { sent: 0, total: 0, errors: [] };
    }),
    new Promise<void>((resolve) => setTimeout(resolve, 7500)),
  ]);
}

const requireAuth = asyncHandler(async (req: AuthedRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً' });
    return;
  }
  const token = authHeader.slice(7).trim();
  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول' });
    return;
  }
  const user = await getUserById(payload.userId);
  if (!user) {
    res.status(401).json({ error: 'تم حذف هذا الحساب، يرجى تسجيل الدخول بحساب صالح' });
    return;
  }
  if (!user.is_active) {
    res.status(403).json({ error: 'الحساب معطّل من قِبل الإدارة' });
    return;
  }
  req.authUser = {
    id: Number(user.id),
    name: user.name,
    username: user.username,
    role: user.role,
    custom_permissions: parsePermissions(user.custom_permissions),
    commission_rate: Number(user.commission_rate ?? 0),
    is_active: Boolean(user.is_active),
  };
  next();
});

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.authUser || (req.authUser.role !== 'SUPER_ADMIN' && req.authUser.role !== 'ADMIN')) {
    res.status(403).json({ error: 'غير مصرح لك بالوصول إلى هذه البيانات المالية أو الإدارية' });
    return;
  }
  next();
}

function requireSuperAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.authUser || req.authUser.role !== 'SUPER_ADMIN') {
    res.status(403).json({ error: 'هذه الميزة حصرية للأدمن الأساسي (صاحب البازار) فقط' });
    return;
  }
  next();
}

function sanitizeCurrencyName(raw: string): string {
  return raw.replace(/[0-9٠-٩]/g, '').trim();
}

function resolveCurrency(
  currencyChoice: string,
  customCurrencyName?: string
): { name: string; symbol: string } | null {
  if (currencyChoice === 'جنيه مصري') {
    return { name: 'جنيه مصري', symbol: 'ج.م' };
  }
  if (currencyChoice === 'دولار') {
    return { name: 'دولار', symbol: '$' };
  }
  if (currencyChoice === 'يورو') {
    return { name: 'يورو', symbol: '€' };
  }
  if (currencyChoice === 'عملة أخرى') {
    const cleaned = sanitizeCurrencyName(String(customCurrencyName ?? ''));
    if (!cleaned) return null;
    return { name: cleaned, symbol: cleaned };
  }
  return null;
}

export function createExpressApp(): express.Express {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '1mb' }));
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (
      process.env.NODE_ENV !== 'production' ||
      req.path.startsWith('/api') ||
      req.path === '/' ||
      req.path.endsWith('.html')
    ) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    next();
  });

  app.use(
    '/api',
    asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
      if (req.path === '/health' || req.path === '/auth/bootstrap-status' || req.path === '/system/settings') {
        next();
        return;
      }
      if (!getDbStatus().persistent) {
        res.status(503).json({
          error:
            'قاعدة البيانات الدائمة غير مربوطة على Vercel. يرجى ربط قاعدة بيانات PostgreSQL (مثل Neon Postgres من تبويب Storage) ثم إعادة النشر (Redeploy).',
          code: 'DB_NOT_CONFIGURED',
        });
        return;
      }
      await ensureDbReady();
      next();
    })
  );

  app.get(
    '/api/health',
    asyncHandler(async (_req: Request, res: Response) => {
      const status = getDbStatus();
      if (!status.persistent) {
        res.status(503).json({
          ok: false,
          db: status.mode,
          persistentDbConfigured: false,
        });
        return;
      }
      await ensureDbReady();
      res.json({
        ok: true,
        db: status.mode,
        persistentDbConfigured: true,
      });
    })
  );

  // ---------- Auth & Bootstrap Routes ----------

  app.get(
    '/api/auth/bootstrap-status',
    asyncHandler(async (_req: Request, res: Response) => {
      const status = getDbStatus();
      if (!status.persistent) {
        res.json({
          needsBootstrap: false,
          persistentDbConfigured: false,
          dbMode: status.mode,
        });
        return;
      }
      await ensureDbReady();
      const row = await dbGet<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM users');
      res.json({
        needsBootstrap: Number(row?.cnt ?? 0) === 0,
        persistentDbConfigured: true,
        dbMode: status.mode,
      });
    })
  );

  app.post(
    '/api/auth/bootstrap',
    asyncHandler(async (req: Request, res: Response) => {
      if (!getDbStatus().persistent) {
        res.status(503).json({
          error:
            'قاعدة البيانات الدائمة غير مربوطة على Vercel. يرجى ربط قاعدة بيانات PostgreSQL ثم إعادة النشر.',
          code: 'DB_NOT_CONFIGURED',
        });
        return;
      }

      const name = String(req.body?.name ?? '').trim();
      const username = String(req.body?.username ?? '').trim().toLowerCase();
      const password = String(req.body?.password ?? '');
      if (!name || !username || password.length < 6) {
        res.status(400).json({ error: 'يرجى إدخال الاسم واسم المستخدم وكلمة مرور لا تقل عن 6 أحرف' });
        return;
      }

      const now = new Date().toISOString();
      const passwordHash = hashPassword(password);
      const perms = JSON.stringify({
        can_view_stock: true,
        can_sell: true,
        can_report_damage: true,
        can_request_return: true,
        can_use_notes_chat: true,
      });

      const createdId = await withTransaction(async (tx) => {
        const countRow = await tx.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM users');
        if (Number(countRow?.cnt ?? 0) > 0) {
          throw new HttpError(403, 'تم إعداد حساب الأدمن الأساسي مسبقاً');
        }
        return tx.insert(
          `INSERT INTO users (name, username, password_hash, role, custom_permissions, commission_rate, fixed_salary, is_active, created_at)
           VALUES (?, ?, ?, 'SUPER_ADMIN', ?, 0, 0, 1, ?)`,
          [name, username, passwordHash, perms, now]
        );
      });

      const user = (await getUserById(createdId))!;
      const token = signToken(Number(user.id), user.role);
      res.status(201).json({ token, user: toPublicUser(user) });
    })
  );

  app.post(
    '/api/auth/login',
    asyncHandler(async (req: Request, res: Response) => {
      if (!getDbStatus().persistent) {
        res.status(503).json({
          error:
            'قاعدة البيانات الدائمة غير مربوطة على Vercel. يرجى ربط قاعدة بيانات PostgreSQL ثم إعادة النشر.',
          code: 'DB_NOT_CONFIGURED',
        });
        return;
      }

      const username = String(req.body?.username ?? '').trim().toLowerCase();
      const password = String(req.body?.password ?? '');
      if (!username || !password) {
        res.status(400).json({ error: 'يرجى إدخال اسم المستخدم وكلمة المرور' });
        return;
      }
      const row = await dbGet<Parameters<typeof toPublicUser>[0]>(
        'SELECT * FROM users WHERE LOWER(username) = ?',
        [username]
      );

      if (!row || !verifyPassword(password, row.password_hash)) {
        res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
        return;
      }
      if (!row.is_active) {
        res.status(403).json({ error: 'تم تعطيل هذا الحساب من قِبل الإدارة' });
        return;
      }
      const token = signToken(Number(row.id), row.role);
      res.json({ token, user: toPublicUser(row) });
    })
  );

  app.get(
    '/api/auth/me',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const user = await getUserById(req.authUser!.id);
      if (!user) {
        res.status(404).json({ error: 'المستخدم غير موجود' });
        return;
      }
      res.json({ user: toPublicUser(user) });
    })
  );

  app.get(
    '/api/alerts',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const [alerts, chat_unread, unseen_damage_count] = await Promise.all([
        buildActiveAlertsForUser(actor.role, actor.id, actor.custom_permissions),
        getUnreadChatSummary(actor.id),
        getUnseenDamageCount(actor.id, actor.role),
      ]);
      res.json({ alerts, chat_unread, unseen_damage_count });
    })
  );

  app.post(
    '/api/alerts/dismiss',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const rawKeys = Array.isArray(req.body?.keys) ? req.body.keys : [];
      const count = await dismissAlertKeysForUser(actor.id, rawKeys);
      if (count > 0) {
        broadcastSync(['alerts'], undefined, [actor.id]);
      }
      res.json({ dismissed: true, count });
    })
  );

  app.post(
    '/api/alerts/clear',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const clearedId = await clearActivityAlertsForUser(actor.id, actor.role, actor.custom_permissions);
      broadcastSync(['alerts'], undefined, [actor.id]);
      res.json({ cleared: true, last_cleared_id: clearedId });
    })
  );

  // ---------- Users & Roles Management ----------

  app.get(
    '/api/users',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const role = req.authUser!.role;
      if (role === 'SELLER') {
        const contacts = await dbAll(
          'SELECT id, name, username, role, job_title, avatar_url, is_active, created_at FROM users WHERE is_active = 1 ORDER BY id ASC'
        );
        res.json({ users: contacts });
        return;
      }
      const rows = await dbAll<Parameters<typeof toPublicUser>[0]>('SELECT * FROM users ORDER BY id ASC');
      res.json({ users: rows.map(toPublicUser) });
    })
  );

  app.post(
    '/api/users',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const name = String(req.body?.name ?? '').trim();
      const username = String(req.body?.username ?? '').trim().toLowerCase();
      const password = String(req.body?.password ?? '');
      const targetRole = String(req.body?.role ?? 'SELLER') as UserRole;
      const rawJobTitle = typeof req.body?.job_title === 'string' ? req.body.job_title.trim() : '';
      const jobTitle = rawJobTitle ? rawJobTitle.slice(0, 60) : null;
      const commissionRate = Number(req.body?.commission_rate ?? 0);
      const fixedSalary = Number(req.body?.fixed_salary ?? 0);
      const hasSalary =
        req.body?.has_salary !== undefined ? Boolean(req.body.has_salary) : fixedSalary > 0;
      const hasCommission =
        req.body?.has_commission !== undefined ? Boolean(req.body.has_commission) : commissionRate > 0;

      if (!name || !username || password.length < 6) {
        res.status(400).json({ error: 'يرجى إدخال الاسم واسم المستخدم وكلمة مرور لا تقل عن 6 أحرف' });
        return;
      }
      if (targetRole === 'SUPER_ADMIN') {
        res.status(403).json({ error: 'لا يمكن إنشاء حساب أدمن أساسي جديد' });
        return;
      }
      if (targetRole === 'ADMIN' && actor.role !== 'SUPER_ADMIN') {
        res.status(403).json({ error: 'الأدمن الأساسي فقط يملك صلاحية منح صلاحية أدمن كامل لآخرين' });
        return;
      }
      if (targetRole !== 'ADMIN' && targetRole !== 'SELLER') {
        res.status(400).json({ error: 'نوع الحساب غير صالح' });
        return;
      }
      if (Number.isNaN(commissionRate) || commissionRate < 0 || commissionRate > 100) {
        res.status(400).json({ error: 'نسبة العمولة يجب أن تكون بين 0 و 100' });
        return;
      }
      if (!Number.isFinite(fixedSalary) || fixedSalary < 0) {
        res.status(400).json({ error: 'الراتب الثابت يجب أن يكون رقماً صحيحاً غير سالب' });
        return;
      }

      const existing = await dbGet('SELECT id FROM users WHERE LOWER(username) = ?', [username]);
      if (existing) {
        res.status(409).json({ error: 'اسم المستخدم مستخدم بالفعل' });
        return;
      }

      const finalHasSalary = targetRole === 'SELLER' && hasSalary;
      const finalHasCommission = targetRole === 'SELLER' && hasCommission;
      const finalSalary = finalHasSalary ? Number(fixedSalary.toFixed(2)) : 0;
      const finalCommission = finalHasCommission ? commissionRate : 0;

      const perms = parsePermissions(JSON.stringify(req.body?.custom_permissions ?? {}));
      const now = new Date().toISOString();
      const newUserId = await dbInsert(
        `INSERT INTO users (name, username, password_hash, role, job_title, custom_permissions, commission_rate, fixed_salary, has_salary, has_commission, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        [
          name,
          username,
          hashPassword(password),
          targetRole,
          jobTitle,
          JSON.stringify(perms),
          finalCommission,
          finalSalary,
          finalHasSalary ? 1 : 0,
          finalHasCommission ? 1 : 0,
          now,
        ]
      );

      const created = (await getUserById(newUserId))!;
      broadcastSync(['users', 'reports']);
      res.status(201).json({ user: toPublicUser(created) });
    })
  );

  app.patch(
    '/api/users/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const targetId = Number(req.params.id);
      const target = await getUserById(targetId);
      if (!target) {
        res.status(404).json({ error: 'الحساب غير موجود' });
        return;
      }
      if (target.role === 'SUPER_ADMIN') {
        res.status(403).json({ error: 'لا يمكن لأي حساب تعديل أو تعطيل أو حذف حساب الأدمن الأساسي' });
        return;
      }
      if (target.role === 'ADMIN' && actor.role !== 'SUPER_ADMIN') {
        res.status(403).json({ error: 'الأدمن الأساسي فقط يملك صلاحية إدارة حسابات الأدمن المعين' });
        return;
      }

      const name = req.body?.name !== undefined ? String(req.body.name).trim() : target.name;
      const isActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : target.is_active;
      const nextJobTitle =
        req.body?.job_title !== undefined
          ? String(req.body.job_title ?? '').trim().slice(0, 60) || null
          : target.job_title ?? null;
      const commissionRate =
        req.body?.commission_rate !== undefined ? Number(req.body.commission_rate) : target.commission_rate;
      const fixedSalary =
        req.body?.fixed_salary !== undefined ? Number(req.body.fixed_salary) : Number(target.fixed_salary ?? 0);
      const nextRole =
        req.body?.role !== undefined && actor.role === 'SUPER_ADMIN'
          ? (String(req.body.role) as UserRole)
          : target.role;

      if (nextRole === 'SUPER_ADMIN' || (nextRole !== 'ADMIN' && nextRole !== 'SELLER')) {
        res.status(400).json({ error: 'دور الحساب غير صالح' });
        return;
      }
      if (Number.isNaN(commissionRate) || commissionRate < 0 || commissionRate > 100) {
        res.status(400).json({ error: 'نسبة العمولة يجب أن تكون بين 0 و 100' });
        return;
      }
      if (!Number.isFinite(fixedSalary) || fixedSalary < 0) {
        res.status(400).json({ error: 'الراتب الثابت يجب أن يكون رقماً صحيحاً غير سالب' });
        return;
      }

      const hasSalary =
        req.body?.has_salary !== undefined
          ? Boolean(req.body.has_salary)
          : Boolean(target.has_salary) || fixedSalary > 0;
      const hasCommission =
        req.body?.has_commission !== undefined
          ? Boolean(req.body.has_commission)
          : Boolean(target.has_commission) || commissionRate > 0;

      const finalHasSalary = nextRole === 'SELLER' && hasSalary;
      const finalHasCommission = nextRole === 'SELLER' && hasCommission;
      const finalSalary = finalHasSalary ? Number(fixedSalary.toFixed(2)) : 0;
      const finalCommission = finalHasCommission ? commissionRate : 0;

      const currentPerms = parsePermissions(target.custom_permissions);
      const updatedPerms =
        req.body?.custom_permissions !== undefined
          ? parsePermissions(JSON.stringify({ ...currentPerms, ...req.body.custom_permissions }))
          : currentPerms;

      let passwordHash = target.password_hash;
      if (req.body?.password && String(req.body.password).length > 0) {
        if (String(req.body.password).length < 6) {
          res.status(400).json({ error: 'كلمة المرور الجديدة يجب ألا تقل عن 6 أحرف' });
          return;
        }
        passwordHash = hashPassword(String(req.body.password));
      }

      await dbRun(
        `UPDATE users SET name = ?, role = ?, job_title = ?, custom_permissions = ?, commission_rate = ?, fixed_salary = ?, has_salary = ?, has_commission = ?, is_active = ?, password_hash = ? WHERE id = ?`,
        [
          name,
          nextRole,
          nextJobTitle,
          JSON.stringify(updatedPerms),
          finalCommission,
          finalSalary,
          finalHasSalary ? 1 : 0,
          finalHasCommission ? 1 : 0,
          isActive,
          passwordHash,
          targetId,
        ]
      );

      const updated = (await getUserById(targetId))!;
      broadcastSync(['users', 'reports']);
      res.json({ user: toPublicUser(updated) });
    })
  );

  app.delete(
    '/api/users/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const targetId = Number(req.params.id);
      const target = await getUserById(targetId);

      if (!target) {
        res.status(404).json({ error: 'الحساب غير موجود' });
        return;
      }
      if (target.role === 'SUPER_ADMIN') {
        res.status(403).json({ error: 'لا يمكن لأي حساب حذف حساب الأدمن الأساسي (صاحب البازار)' });
        return;
      }
      if (targetId === actor.id) {
        res.status(400).json({ error: 'لا يمكنك حذف حسابك الشخصي أثناء تسجيل الدخول' });
        return;
      }

      await withTransaction(async (tx) => {
        await tx.run('UPDATE invoices SET seller_id = NULL WHERE seller_id = ?', [targetId]);
        await tx.run('UPDATE return_requests SET requested_by = NULL WHERE requested_by = ?', [targetId]);
        await tx.run('UPDATE return_requests SET approved_by = NULL WHERE approved_by = ?', [targetId]);
        await tx.run('UPDATE damage_logs SET reported_by = NULL WHERE reported_by = ?', [targetId]);
        await tx.run('UPDATE notes SET author_id = NULL WHERE author_id = ?', [targetId]);
        await tx.run('UPDATE notes SET target_user_id = NULL WHERE target_user_id = ?', [targetId]);
        await tx.run('UPDATE stocktaking_counts SET updated_by = NULL WHERE updated_by = ?', [targetId]);
        await tx.run('UPDATE currency_exchange_rates SET updated_by = NULL WHERE updated_by = ?', [targetId]);
        await tx.run('UPDATE bazaar_expenses SET created_by = NULL WHERE created_by = ?', [targetId]);
        await tx.run('UPDATE supplier_orders SET created_by = NULL WHERE created_by = ?', [targetId]);
        await tx.run('DELETE FROM chat_messages WHERE sender_id = ? OR receiver_id = ?', [targetId, targetId]);
        await tx.run('DELETE FROM note_reads WHERE user_id = ?', [targetId]);
        await tx.run('DELETE FROM user_dismissed_alerts WHERE user_id = ?', [targetId]);
        await tx.run('DELETE FROM users WHERE id = ?', [targetId]);
      });

      realtimeHooks.disconnectUser?.(targetId);
      await removeAvatarFile(target.avatar_url);
      broadcastSync(['users', 'notes', 'chat']);
      res.json({ deleted: true });
    })
  );

  app.post(
    '/api/users/me/avatar',
    requireAuth,
    (req: AuthedRequest, res: Response, next: NextFunction) => {
      avatarUpload.single('avatar')(req, res, (err: unknown) => {
        if (err) {
          const errCode = typeof err === 'object' && err !== null && 'code' in err ? (err as { code?: string }).code : '';
          const errMsg = err instanceof Error ? err.message : '';
          if (errCode === 'LIMIT_FILE_SIZE') {
            res.status(400).json({ error: 'حجم صورة الحساب يتجاوز الحد الأقصى (5 ميجابايت)' });
            return;
          }
          if (errMsg === 'INVALID_AVATAR_TYPE') {
            res.status(400).json({ error: 'يرجى اختيار صورة بصيغة JPG أو PNG أو WebP أو GIF فقط' });
            return;
          }
          res.status(400).json({ error: 'تعذر رفع صورة الحساب، يرجى المحاولة مرة أخرى' });
          return;
        }
        next();
      });
    },
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      if (!req.file) {
        res.status(400).json({ error: 'يرجى اختيار صورة للحساب أولاً' });
        return;
      }
      const existing = await getUserById(actor.id);
      if (!existing) {
        res.status(404).json({ error: 'الحساب غير موجود' });
        return;
      }

      const extMap: Record<string, string> = {
        'image/jpeg': '.jpg',
        'image/png': '.png',
        'image/webp': '.webp',
        'image/gif': '.gif',
      };
      const ext = extMap[req.file.mimetype] || '.jpg';
      const fileKey = `${crypto.randomUUID()}${ext}`;
      const origName = decodeOriginalFilename(req.file.originalname || `avatar${ext}`);
      await saveUploadedFileToDb('avatar', fileKey, req.file.mimetype, origName, req.file.buffer);

      const nextAvatarUrl = `/api/avatars/${fileKey}`;
      await dbRun('UPDATE users SET avatar_url = ? WHERE id = ?', [nextAvatarUrl, actor.id]);
      await removeAvatarFile(existing.avatar_url);

      const updated = (await getUserById(actor.id))!;
      broadcastSync(['users', 'notes', 'chat']);
      res.json({ user: toPublicUser(updated) });
    })
  );

  app.delete(
    '/api/users/me/avatar',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const existing = await getUserById(actor.id);
      if (!existing) {
        res.status(404).json({ error: 'الحساب غير موجود' });
        return;
      }
      await removeAvatarFile(existing.avatar_url);
      await dbRun('UPDATE users SET avatar_url = NULL WHERE id = ?', [actor.id]);
      const updated = (await getUserById(actor.id))!;
      broadcastSync(['users', 'notes', 'chat']);
      res.json({ user: toPublicUser(updated) });
    })
  );

  app.get(
    '/api/avatars/:fileKey',
    asyncHandler(async (req: Request, res: Response) => {
      const authHeader = req.headers.authorization;
      const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
      const rawToken =
        authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : queryToken;

      if (!rawToken) {
        res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً' });
        return;
      }
      const payload = verifyToken(rawToken);
      if (!payload) {
        res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول' });
        return;
      }
      const actor = await getUserById(payload.userId);
      if (!actor || !actor.is_active) {
        res.status(401).json({ error: 'الحساب غير صالح أو معطّل' });
        return;
      }

      const safeKey = path.basename(String(req.params.fileKey || ''));
      if (!safeKey || safeKey === '.' || safeKey === '..') {
        res.status(400).json({ error: 'معرف الصورة غير صالح' });
        return;
      }

      const dbFile = await dbGet<{ mime_type: string; data_base64: string }>(
        "SELECT mime_type, data_base64 FROM stored_files WHERE file_key = ? AND scope = 'avatar'",
        [safeKey]
      );
      if (dbFile) {
        const buf = Buffer.from(dbFile.data_base64, 'base64');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=86400');
        res.setHeader('Content-Type', dbFile.mime_type || 'image/jpeg');
        res.send(buf);
        return;
      }

      const baseDir = path.resolve(getAvatarsDir());
      const filePath = path.resolve(baseDir, safeKey);
      if (!filePath.startsWith(baseDir + path.sep) || !fs.existsSync(filePath)) {
        res.status(404).json({ error: 'صورة الحساب غير موجودة' });
        return;
      }

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.sendFile(filePath);
    })
  );

  // ---------- Products & Inventory (Hard Delete + Snapshot Preservation) ----------

  app.get(
    '/api/products',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      if (
        actor.role === 'SELLER' &&
        !actor.custom_permissions.can_view_stock &&
        !actor.custom_permissions.can_sell &&
        !actor.custom_permissions.can_report_damage &&
        !actor.custom_permissions.can_request_return
      ) {
        res.status(403).json({ error: 'ليس لديك صلاحية الاطلاع على الأصناف والمخزون' });
        return;
      }
      const [products, next_invoice_number, next_product_sku] = await Promise.all([
        listProducts(actor.role, actor.custom_permissions.can_view_stock),
        getNextInvoiceNumber(),
        getNextProductSku(),
      ]);
      res.json({
        products,
        next_invoice_number,
        next_product_sku,
      });
    })
  );

  app.post(
    '/api/products',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const name = String(req.body?.name ?? '').trim();
      const category = String(req.body?.category ?? 'عام').trim() || 'عام';
      const stockQty = Number(req.body?.stock_quantity ?? 0);
      const lowStockAlert = Number(req.body?.low_stock_alert ?? 5);
      const wholesalePrice = Number(req.body?.wholesale_price ?? 0);
      const minSellingPrice = Number(req.body?.min_selling_price ?? 0);
      const rawBarcode = req.body?.barcode !== undefined ? String(req.body.barcode ?? '').trim() : '';

      if (!name || Number.isNaN(stockQty) || stockQty < 0 || Number.isNaN(lowStockAlert) || lowStockAlert < 0) {
        res.status(400).json({ error: 'بيانات الصنف أو الكمية غير صالحة' });
        return;
      }
      if (Number.isNaN(wholesalePrice) || wholesalePrice < 0 || Number.isNaN(minSellingPrice) || minSellingPrice < 0) {
        res.status(400).json({ error: 'سعر الجملة والحد الأدنى للبيع يجب أن يكونا أرقاماً صالحة' });
        return;
      }
      if (rawBarcode.length > 255) {
        res.status(400).json({ error: 'قيمة الباركود أو رمز QR طويلة جداً (الحد الأقصى 255 حرفاً)' });
        return;
      }

      if (rawBarcode) {
        const dup = await dbGet<{ id: number; name: string }>(
          `SELECT id, name FROM products
           WHERE LOWER(TRIM(COALESCE(barcode, ''))) = LOWER(?)
              OR LOWER(TRIM(COALESCE(sku, ''))) = LOWER(?)
           LIMIT 1`,
          [rawBarcode, rawBarcode]
        );
        if (dup) {
          res.status(409).json({
            error: `هذا الباركود أو رمز QR مسجل بالفعل للصنف "${dup.name}"`,
            duplicate_product_id: dup.id,
          });
          return;
        }
      }

      const now = new Date().toISOString();
      const productId = await withTransaction(async (tx) => {
        await tx.run('INSERT INTO categories (name, created_at) VALUES (?, ?) ON CONFLICT(name) DO NOTHING', [
          category,
          now,
        ]);
        const newId = await tx.insert(
          `INSERT INTO products (name, sku, barcode, category, stock_quantity, low_stock_alert, wholesale_price, min_selling_price, created_at, updated_at)
           VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?)`,
          [name, category, Math.floor(stockQty), Math.floor(lowStockAlert), wholesalePrice, minSellingPrice, now, now]
        );
        const autoSku = generateProductSku(newId);
        const resolvedBarcode = rawBarcode || generateProductBarcode(newId);
        await tx.run('UPDATE products SET sku = ?, barcode = ? WHERE id = ?', [autoSku, resolvedBarcode, newId]);
        return newId;
      });

      if (Math.floor(stockQty) <= Math.floor(lowStockAlert)) {
        await sendNotification(
          {
            id: `active-low-${productId}`,
            kind: 'LOW_STOCK',
            title: 'تنبيه انخفاض المخزون',
            message: `الصنف "${name}" رصيده الحالي (${Math.floor(stockQty)}) وصل إلى الحد الأدنى للتنبيه (${Math.floor(lowStockAlert)})`,
            created_at: now,
            ref_id: productId,
          },
          (m) => m.role === 'SUPER_ADMIN' || m.role === 'ADMIN',
          { pushEventId: `active-low-${productId}-${Date.now()}` }
        );
      }

      broadcastSync(['products', 'categories', 'stocktaking', 'dashboard']);
      const created = await dbGet('SELECT * FROM products WHERE id = ?', [productId]);
      res.status(201).json({ product: created, barcode_is_custom: Boolean(rawBarcode) });
    })
  );

  app.patch(
    '/api/products/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const productId = Number(req.params.id);
      const existing = await dbGet<{
        id: number;
        name: string;
        sku: string | null;
        barcode: string | null;
        category: string | null;
        stock_quantity: number;
        low_stock_alert: number;
        wholesale_price: number;
        min_selling_price: number;
      }>('SELECT * FROM products WHERE id = ?', [productId]);
      if (!existing) {
        res.status(404).json({ error: 'الصنف غير موجود' });
        return;
      }

      const name = req.body?.name !== undefined ? String(req.body.name).trim() : existing.name;
      const category =
        req.body?.category !== undefined
          ? String(req.body.category ?? '').trim() || 'عام'
          : existing.category && existing.category.trim()
            ? existing.category
            : 'عام';
      const sku = existing.sku && existing.sku.trim() ? existing.sku : generateProductSku(productId);

      let barcode = existing.barcode && existing.barcode.trim() ? existing.barcode : generateProductBarcode(productId);
      if (req.body?.barcode !== undefined) {
        const nextBarcode = String(req.body.barcode ?? '').trim();
        if (nextBarcode.length > 255) {
          res.status(400).json({ error: 'قيمة الباركود أو رمز QR طويلة جداً (الحد الأقصى 255 حرفاً)' });
          return;
        }
        if (nextBarcode) {
          const dup = await dbGet<{ id: number; name: string }>(
            `SELECT id, name FROM products
             WHERE id != ?
               AND (LOWER(TRIM(COALESCE(barcode, ''))) = LOWER(?)
                 OR LOWER(TRIM(COALESCE(sku, ''))) = LOWER(?))
             LIMIT 1`,
            [productId, nextBarcode, nextBarcode]
          );
          if (dup) {
            res.status(409).json({
              error: `هذا الباركود أو رمز QR مسجل بالفعل للصنف "${dup.name}"`,
              duplicate_product_id: dup.id,
            });
            return;
          }
          barcode = nextBarcode;
        } else {
          barcode = generateProductBarcode(productId);
        }
      }

      const stockQty =
        req.body?.stock_quantity !== undefined
          ? Math.floor(Number(req.body.stock_quantity))
          : Number(existing.stock_quantity);
      const lowStockAlert =
        req.body?.low_stock_alert !== undefined
          ? Math.floor(Number(req.body.low_stock_alert))
          : Number(existing.low_stock_alert);
      const wholesalePrice =
        req.body?.wholesale_price !== undefined
          ? Number(req.body.wholesale_price)
          : Number(existing.wholesale_price);
      const minSellingPrice =
        req.body?.min_selling_price !== undefined
          ? Number(req.body.min_selling_price)
          : Number(existing.min_selling_price);

      if (!name || stockQty < 0 || lowStockAlert < 0 || wholesalePrice < 0 || minSellingPrice < 0) {
        res.status(400).json({ error: 'القيم المدخلة غير صالحة' });
        return;
      }

      const now = new Date().toISOString();
      await dbRun('INSERT INTO categories (name, created_at) VALUES (?, ?) ON CONFLICT(name) DO NOTHING', [
        category,
        now,
      ]);
      await dbRun(
        `UPDATE products SET name = ?, sku = ?, barcode = ?, category = ?, stock_quantity = ?, low_stock_alert = ?, wholesale_price = ?, min_selling_price = ?, updated_at = ? WHERE id = ?`,
        [name, sku, barcode, category, stockQty, lowStockAlert, wholesalePrice, minSellingPrice, now, productId]
      );

      if (stockQty <= lowStockAlert) {
        await sendNotification(
          {
            id: `active-low-${productId}`,
            kind: 'LOW_STOCK',
            title: 'تنبيه انخفاض المخزون',
            message: `الصنف "${name}" رصيده الحالي (${stockQty}) وصل إلى الحد الأدنى (${lowStockAlert})`,
            created_at: now,
            ref_id: productId,
          },
          (m) => m.role === 'SUPER_ADMIN' || m.role === 'ADMIN',
          { pushEventId: `active-low-${productId}-${Date.now()}` }
        );
      }

      broadcastSync(['products', 'categories', 'stocktaking', 'dashboard']);
      const updated = await dbGet('SELECT * FROM products WHERE id = ?', [productId]);
      res.json({ product: updated });
    })
  );

  app.delete(
    '/api/products/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const productId = Number(req.params.id);
      const existing = await dbGet('SELECT id FROM products WHERE id = ?', [productId]);
      if (!existing) {
        res.status(404).json({ error: 'الصنف غير موجود' });
        return;
      }
      await withTransaction(async (tx) => {
        await tx.run('UPDATE invoice_items SET product_id = NULL WHERE product_id = ?', [productId]);
        await tx.run('UPDATE damage_logs SET product_id = NULL WHERE product_id = ?', [productId]);
        await tx.run('UPDATE supplier_orders SET product_id = NULL WHERE product_id = ?', [productId]);
        await tx.run('DELETE FROM stocktaking_counts WHERE product_id = ?', [productId]);
        await tx.run('DELETE FROM products WHERE id = ?', [productId]);
      });
      broadcastSync(['products', 'stocktaking', 'dashboard']);
      res.json({ deleted: true });
    })
  );

  // ---------- POS Sales & Invoices ----------

  app.get(
    '/api/invoices',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const rawSellerId = req.query.sellerId ? Number(req.query.sellerId) : undefined;
      const filterSellerId =
        rawSellerId && Number.isFinite(rawSellerId) && rawSellerId > 0 ? Math.floor(rawSellerId) : undefined;
      const invoices = await listInvoices(actor.role, actor.id, filterSellerId);
      res.json({ invoices });
    })
  );

  app.post(
    '/api/invoices',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      if (actor.role === 'SELLER' && !actor.custom_permissions.can_sell) {
        res.status(403).json({ error: 'ليس لديك صلاحية تنفيذ عمليات البيع' });
        return;
      }

      const currencyChoice = String(req.body?.currency_choice ?? '');
      const customCurrencyName = String(req.body?.custom_currency_name ?? '');
      const currency = resolveCurrency(currencyChoice, customCurrencyName);
      if (!currency) {
        res.status(400).json({ error: 'يرجى اختيار نوع العملة أو كتابة اسم العملة الأخرى بدون أرقام' });
        return;
      }

      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      if (rawItems.length === 0) {
        res.status(400).json({ error: 'الفاتورة فارغة، أضف صنفاً واحداً على الأقل' });
        return;
      }

      interface ValidatedCartItem {
        productId: number;
        productName: string;
        quantity: number;
        unitSellPrice: number;
        unitWholesalePrice: number;
        newStock: number;
        lowStockAlert: number;
      }

      const now = new Date().toISOString();
      const { invoiceId, invoiceNumber, validatedItems } = await withTransaction(async (tx) => {
        const itemsOut: ValidatedCartItem[] = [];
        const requestedQtyByProduct = new Map<number, number>();

        for (const raw of rawItems) {
          const productId = Number(raw?.product_id);
          const quantity = Math.floor(Number(raw?.quantity ?? 0));
          const unitSellPrice = Number(raw?.unit_sell_price ?? 0);

          if (!productId || quantity <= 0 || Number.isNaN(unitSellPrice) || unitSellPrice <= 0) {
            throw new HttpError(400, 'بيانات أحد الأصناف في السلة غير مكتملة أو غير صالحة');
          }

          const product = await tx.get<{
            id: number;
            name: string;
            stock_quantity: number;
            low_stock_alert: number;
            wholesale_price: number;
            min_selling_price: number;
          }>('SELECT * FROM products WHERE id = ?', [productId]);

          if (!product) {
            throw new HttpError(404, 'أحد الأصناف المختارة غير موجود في المخزون');
          }

          const stockQty = Number(product.stock_quantity);
          const minSell = Number(product.min_selling_price);
          const wholesale = Number(product.wholesale_price);
          const lowAlert = Number(product.low_stock_alert);

          const prevRequested = requestedQtyByProduct.get(productId) ?? 0;
          const totalRequested = prevRequested + quantity;
          if (totalRequested > stockQty) {
            throw new HttpError(
              400,
              `الكمية المطلوبة من "${product.name}" (${totalRequested}) تتجاوز المتاح بالمخزون (${stockQty})`
            );
          }
          requestedQtyByProduct.set(productId, totalRequested);

          if (currency.name === 'جنيه مصري' && unitSellPrice < minSell) {
            throw new HttpError(
              400,
              `مرفوض البيع بالخسارة: السعر المدخل لصنف "${product.name}" (${unitSellPrice} ج.م) أقل من الحد الأدنى للبيع (${minSell} ج.م)`
            );
          }

          itemsOut.push({
            productId: product.id,
            productName: product.name,
            quantity,
            unitSellPrice,
            unitWholesalePrice: wholesale,
            newStock: stockQty - totalRequested,
            lowStockAlert: lowAlert,
          });
        }

        const maxInvRow = await tx.get<{ max_num: number }>(
          'SELECT COALESCE(MAX(invoice_number), 1000) AS max_num FROM invoices'
        );
        const nextInvNumber = Number(maxInvRow?.max_num ?? 1000) + 1;

        const invId = await tx.insert(
          `INSERT INTO invoices (invoice_number, seller_id, seller_name_snapshot, currency_name, currency_symbol, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [nextInvNumber, actor.id, actor.name, currency.name, currency.symbol, now]
        );

        for (const item of itemsOut) {
          await tx.run(
            `INSERT INTO invoice_items (invoice_id, product_id, product_name_snapshot, quantity, unit_sell_price, unit_wholesale_price_snapshot, currency_name, currency_symbol, returned_quantity)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
            [
              invId,
              item.productId,
              item.productName,
              item.quantity,
              item.unitSellPrice,
              item.unitWholesalePrice,
              currency.name,
              currency.symbol,
            ]
          );
          await tx.run('UPDATE products SET stock_quantity = stock_quantity - ?, updated_at = ? WHERE id = ?', [
            item.quantity,
            now,
            item.productId,
          ]);
        }

        return { invoiceId: invId, invoiceNumber: nextInvNumber, validatedItems: itemsOut };
      });

      const lowStockTasks: Promise<void>[] = [];
      for (const item of validatedItems) {
        if (item.newStock <= item.lowStockAlert) {
          lowStockTasks.push(
            sendNotification(
              {
                id: `active-low-${item.productId}`,
                kind: 'LOW_STOCK',
                title: 'تنبيه انخفاض المخزون',
                message: `الصنف "${item.productName}" وصل رصيده إلى ${item.newStock} قطعة (حد التنبيه: ${item.lowStockAlert})`,
                created_at: now,
                ref_id: item.productId,
              },
              (m) => m.role === 'SUPER_ADMIN' || m.role === 'ADMIN',
              { pushEventId: `active-low-${item.productId}-${invoiceId}` }
            )
          );
        }
      }

      const saleSummary = validatedItems.map((i) => `${i.productName} (${i.quantity})`).join('، ');
      const saleTotal = Number(
        validatedItems.reduce((sum, i) => sum + i.quantity * i.unitSellPrice, 0).toFixed(2)
      );
      const saleNotif = await insertActivityNotification({
        kind: 'SALE',
        title: `عملية بيع جديدة — فاتورة #${invoiceNumber}`,
        message: `بواسطة ${actor.name}: ${saleSummary} — الإجمالي: ${saleTotal.toLocaleString('en-US', {
          maximumFractionDigits: 2,
        })} ${currency.symbol}`,
        actorId: actor.id,
        targetRole: 'ALL',
        refId: invoiceId,
        createdAt: now,
      });
      await Promise.all([
        sendNotification(saleNotif, (m) => m.userId !== actor.id),
        ...lowStockTasks,
      ]);

      broadcastSync(['invoices', 'products', 'dashboard', 'stocktaking', 'reports', 'alerts']);
      const createdInvoice = (await listInvoices(actor.role, actor.id)).find((inv) => inv.id === invoiceId) ?? null;
      res.status(201).json({ invoice_id: invoiceId, invoice_number: invoiceNumber, invoice: createdInvoice });
    })
  );

  // ---------- Item-Level Return Workflow ----------

  app.get(
    '/api/returns',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      if (actor.role === 'SELLER' && !actor.custom_permissions.can_request_return) {
        res.status(403).json({ error: 'ليس لديك صلاحية الاطلاع على طلبات الاسترجاع' });
        return;
      }
      const returns = await listReturnRequests(actor.role, actor.id);
      res.json({ returns });
    })
  );

  app.post(
    '/api/returns',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      if (actor.role === 'SELLER' && !actor.custom_permissions.can_request_return) {
        res.status(403).json({ error: 'ليس لديك صلاحية إرسال طلبات الاسترجاع' });
        return;
      }

      const invoiceItemId = Number(req.body?.invoice_item_id);
      const returnQuantity = Math.floor(Number(req.body?.return_quantity ?? 0));
      const returnReason = String(req.body?.return_reason ?? '').trim();

      if (!invoiceItemId || returnQuantity <= 0 || !returnReason) {
        res.status(400).json({ error: 'يرجى تحديد الصنف وكمية الاسترجاع وكتابة سبب الاسترجاع' });
        return;
      }

      const item = await dbGet<{
        id: number;
        invoice_id: number;
        invoice_number: number;
        seller_id: number;
        product_name_snapshot: string;
        quantity: number;
        returned_quantity: number;
      }>(
        `SELECT ii.*, inv.invoice_number, inv.seller_id
         FROM invoice_items ii
         JOIN invoices inv ON inv.id = ii.invoice_id
         WHERE ii.id = ?`,
        [invoiceItemId]
      );

      if (!item) {
        res.status(404).json({ error: 'بند الفاتورة غير موجود' });
        return;
      }

      if (actor.role === 'SELLER' && item.seller_id !== actor.id) {
        res.status(403).json({ error: 'لا يمكنك طلب استرجاع لفاتورة بائع آخر' });
        return;
      }

      const activeReservedRow = await dbGet<{ reserved: number }>(
        `SELECT COALESCE(SUM(return_quantity), 0) AS reserved
         FROM return_requests
         WHERE invoice_item_id = ? AND status IN ('PENDING', 'APPROVED')`,
        [invoiceItemId]
      );

      const availableToReturn =
        Number(item.quantity) - Number(item.returned_quantity) - Number(activeReservedRow?.reserved ?? 0);
      if (returnQuantity > availableToReturn) {
        res.status(400).json({ error: `الكمية المتاحة للاسترجاع من هذا البند هي (${availableToReturn}) فقط` });
        return;
      }

      const now = new Date().toISOString();
      const initialStatus = 'PENDING';

      const returnId = await dbInsert(
        `INSERT INTO return_requests (invoice_id, invoice_item_id, requested_by, approved_by, return_quantity, return_reason, status, created_at, approved_at)
         VALUES (?, ?, ?, NULL, ?, ?, 'PENDING', ?, NULL)`,
        [item.invoice_id, item.id, actor.id, returnQuantity, returnReason, now]
      );

      const retReqNotif = await insertActivityNotification({
        kind: 'RETURN_REQUEST',
        title: 'طلب استرجاع جديد بانتظار الموافقة',
        message: `بواسطة ${actor.name}: فاتورة #${item.invoice_number} — ${item.product_name_snapshot} (${returnQuantity} قطعة) — السبب: ${returnReason}`,
        actorId: actor.id,
        targetRole: 'ALL',
        refId: returnId,
        createdAt: now,
      });
      await sendNotification(retReqNotif, (m) => m.userId !== actor.id);

      broadcastSync(['returns', 'dashboard', 'alerts']);
      res.status(201).json({ id: returnId, status: initialStatus });
    })
  );

  app.post(
    '/api/returns/:id/approve',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const reqId = Number(req.params.id);
      const rr = await dbGet<{
        id: number;
        requested_by: number;
        status: string;
        invoice_number: number;
        product_name_snapshot: string;
        return_quantity: number;
      }>(
        `SELECT rr.*, inv.invoice_number, ii.product_name_snapshot
         FROM return_requests rr
         JOIN invoices inv ON inv.id = rr.invoice_id
         JOIN invoice_items ii ON ii.id = rr.invoice_item_id
         WHERE rr.id = ?`,
        [reqId]
      );

      if (!rr) {
        res.status(404).json({ error: 'طلب الاسترجاع غير موجود' });
        return;
      }
      if (rr.status !== 'PENDING') {
        res.status(400).json({ error: 'تم البت في هذا الطلب مسبقاً' });
        return;
      }

      const now = new Date().toISOString();
      await dbRun(`UPDATE return_requests SET status = 'APPROVED', approved_by = ?, approved_at = ? WHERE id = ?`, [
        actor.id,
        now,
        reqId,
      ]);

      const retAppNotif = await insertActivityNotification({
        kind: 'RETURN_APPROVED',
        title: 'تمت الموافقة على طلب الاسترجاع',
        message: `تمت موافقة الإدارة على استرجاع ${rr.product_name_snapshot} (فاتورة #${rr.invoice_number}). يرجى تأكيد إتمام الاسترجاع عند استلام القطعة من العميل.`,
        actorId: actor.id,
        targetRole: 'ALL',
        refId: reqId,
        createdAt: now,
      });
      await sendNotification(retAppNotif, (m) => m.userId !== actor.id);

      broadcastSync(['returns', 'dashboard', 'alerts']);
      res.json({ status: 'APPROVED' });
    })
  );

  app.post(
    '/api/returns/:id/reject',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const reqId = Number(req.params.id);
      const rr = await dbGet<{
        id: number;
        requested_by: number;
        status: string;
        return_quantity: number;
        invoice_number: number;
        product_name_snapshot: string;
      }>(
        `SELECT rr.id, rr.requested_by, rr.status, rr.return_quantity, inv.invoice_number, ii.product_name_snapshot
         FROM return_requests rr
         JOIN invoices inv ON inv.id = rr.invoice_id
         JOIN invoice_items ii ON ii.id = rr.invoice_item_id
         WHERE rr.id = ?`,
        [reqId]
      );
      if (!rr) {
        res.status(404).json({ error: 'طلب الاسترجاع غير موجود' });
        return;
      }
      if (rr.status !== 'PENDING') {
        res.status(400).json({ error: 'تم البت في هذا الطلب مسبقاً' });
        return;
      }

      const now = new Date().toISOString();
      await dbRun(`UPDATE return_requests SET status = 'REJECTED', approved_by = ?, approved_at = ? WHERE id = ?`, [
        actor.id,
        now,
        reqId,
      ]);

      const retRejNotif = await insertActivityNotification({
        kind: 'RETURN_REJECTED',
        title: 'تم رفض طلب الاسترجاع',
        message: `رفضت الإدارة طلب استرجاع ${rr.product_name_snapshot} (${rr.return_quantity} قطعة) — فاتورة #${rr.invoice_number}.`,
        actorId: actor.id,
        targetRole: 'ALL',
        refId: reqId,
        createdAt: now,
      });
      await sendNotification(retRejNotif, (m) => m.userId !== actor.id);

      broadcastSync(['returns', 'dashboard', 'alerts']);
      res.json({ status: 'REJECTED' });
    })
  );

  app.post(
    '/api/returns/:id/confirm',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      if (actor.role === 'SELLER' && !actor.custom_permissions.can_request_return) {
        res.status(403).json({ error: 'ليس لديك صلاحية تأكيد استلام المرتجعات' });
        return;
      }
      const reqId = Number(req.params.id);

      const rr = await dbGet<{
        id: number;
        invoice_item_id: number;
        requested_by: number;
        seller_id: number;
        status: string;
        return_quantity: number;
        invoice_number: number;
        product_id: number | null;
        product_name_snapshot: string;
        quantity: number;
        returned_quantity: number;
      }>(
        `SELECT rr.*, inv.invoice_number, inv.seller_id, ii.product_id, ii.product_name_snapshot, ii.quantity, ii.returned_quantity
         FROM return_requests rr
         JOIN invoices inv ON inv.id = rr.invoice_id
         JOIN invoice_items ii ON ii.id = rr.invoice_item_id
         WHERE rr.id = ?`,
        [reqId]
      );

      if (!rr) {
        res.status(404).json({ error: 'طلب الاسترجاع غير موجود' });
        return;
      }
      if (rr.status !== 'APPROVED') {
        res.status(400).json({ error: 'لا يمكن تأكيد الاسترجاع قبل موافقة الأدمن على الطلب' });
        return;
      }
      if (actor.role === 'SELLER' && rr.requested_by !== actor.id && rr.seller_id !== actor.id) {
        res.status(403).json({ error: 'غير مصرح لك بتأكيد هذا الاسترجاع' });
        return;
      }
      if (Number(rr.returned_quantity) + Number(rr.return_quantity) > Number(rr.quantity)) {
        res.status(400).json({ error: 'تتجاوز كمية الاسترجاع كمية الصنف المباعة في الفاتورة' });
        return;
      }

      const now = new Date().toISOString();
      await withTransaction(async (tx) => {
        await tx.run(`UPDATE return_requests SET status = 'COMPLETED', completed_at = ? WHERE id = ?`, [now, reqId]);
        await tx.run('UPDATE invoice_items SET returned_quantity = returned_quantity + ? WHERE id = ?', [
          rr.return_quantity,
          rr.invoice_item_id,
        ]);
        if (rr.product_id !== null) {
          await tx.run('UPDATE products SET stock_quantity = stock_quantity + ?, updated_at = ? WHERE id = ?', [
            rr.return_quantity,
            now,
            rr.product_id,
          ]);
        }
      });

      const retDoneNotif = await insertActivityNotification({
        kind: 'RETURN_COMPLETED',
        title: 'تم تأكيد استلام المرتجع وتحديث المخزون',
        message: `تم استلام ${rr.return_quantity} قطعة من "${rr.product_name_snapshot}" (فاتورة #${rr.invoice_number}) وإعادتها للمخزون.`,
        actorId: actor.id,
        targetRole: 'ALL',
        refId: reqId,
        createdAt: now,
      });
      await sendNotification(retDoneNotif, (m) => m.userId !== actor.id);

      broadcastSync(['returns', 'invoices', 'products', 'dashboard', 'stocktaking', 'reports', 'alerts']);
      res.json({ status: 'COMPLETED' });
    })
  );

  // ---------- Damage System (Wholesale Price Deducted from Net Profit ONLY) ----------

  app.get(
    '/api/damage-logs',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      if (actor.role === 'SELLER' && !actor.custom_permissions.can_report_damage) {
        res.status(403).json({ error: 'ليس لديك صلاحية الاطلاع على سجل الهالك' });
        return;
      }
      const logs = await listDamageLogs(actor.role);
      res.json({ damage_logs: logs });
    })
  );

  app.post(
    '/api/damage-logs',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      if (actor.role === 'SELLER' && !actor.custom_permissions.can_report_damage) {
        res.status(403).json({ error: 'ليس لديك صلاحية تسجيل الهالك' });
        return;
      }

      const productId = Number(req.body?.product_id);
      const quantity = Math.floor(Number(req.body?.quantity ?? 0));
      const reason = String(req.body?.reason ?? '').trim();

      if (!productId || quantity <= 0 || !reason) {
        res.status(400).json({ error: 'يرجى اختيار الصنف والكمية التالفة وكتابة السبب' });
        return;
      }

      const now = new Date().toISOString();
      const { damageLogId, product, newStock } = await withTransaction(async (tx) => {
        const prod = await tx.get<{
          id: number;
          name: string;
          stock_quantity: number;
          low_stock_alert: number;
          wholesale_price: number;
        }>('SELECT * FROM products WHERE id = ?', [productId]);

        if (!prod) {
          throw new HttpError(404, 'الصنف غير موجود');
        }
        const currentStock = Number(prod.stock_quantity);
        if (quantity > currentStock) {
          throw new HttpError(
            400,
            `الكمية المسجلة كهالك (${quantity}) أكبر من المتاح بالمخزون (${currentStock})`
          );
        }

        const nextStock = currentStock - quantity;
        const dmgId = await tx.insert(
          `INSERT INTO damage_logs (product_id, product_name_snapshot, reported_by, quantity, unit_wholesale_price_snapshot, currency_name, reason, created_at)
           VALUES (?, ?, ?, ?, ?, 'جنيه مصري', ?, ?)`,
          [prod.id, prod.name, actor.id, quantity, prod.wholesale_price, reason, now]
        );
        await tx.run('UPDATE products SET stock_quantity = ?, updated_at = ? WHERE id = ?', [
          nextStock,
          now,
          prod.id,
        ]);
        return { damageLogId: dmgId, product: prod, newStock: nextStock };
      });

      const dmgNotif = await insertActivityNotification({
        kind: 'DAMAGE',
        title: 'تم تسجيل قطعة تالفة / هالكة',
        message: `سجّل ${actor.name} هالك (${quantity} قطعة) من "${product.name}" — السبب: ${reason}`,
        actorId: actor.id,
        targetRole: 'ALL',
        refId: damageLogId,
        createdAt: now,
      });
      const notifyTasks: Promise<void>[] = [sendNotification(dmgNotif, (m) => m.userId !== actor.id)];
      if (newStock <= Number(product.low_stock_alert)) {
        notifyTasks.push(
          sendNotification(
            {
              id: `active-low-${product.id}`,
              kind: 'LOW_STOCK',
              title: 'تنبيه انخفاض المخزون',
              message: `الصنف "${product.name}" رصيده الحالي (${newStock}) وصل للحد الأدنى للتنبيه`,
              created_at: now,
              ref_id: product.id,
            },
            (m) => m.role === 'SUPER_ADMIN' || m.role === 'ADMIN',
            { pushEventId: `active-low-${product.id}-dmg-${damageLogId}` }
          )
        );
      }
      await Promise.all(notifyTasks);

      broadcastSync(['damage', 'products', 'dashboard', 'stocktaking', 'alerts']);
      res.status(201).json({ recorded: true, id: damageLogId });
    })
  );

  app.post(
    '/api/damage-logs/mark-seen',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const maxRow = await dbGet<{ max_id: number }>('SELECT COALESCE(MAX(id), 0) AS max_id FROM damage_logs');
      const maxId = Number(maxRow?.max_id ?? 0);
      const now = new Date().toISOString();
      await dbRun(
        `INSERT INTO damage_reads (user_id, last_seen_damage_id, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET last_seen_damage_id = ${sqlGreatest(
           'damage_reads.last_seen_damage_id',
           'excluded.last_seen_damage_id'
         )}, updated_at = excluded.updated_at`,
        [actor.id, maxId, now]
      );

      broadcastSync(['alerts'], undefined, [actor.id]);
      res.json({ ok: true, last_seen_damage_id: maxId });
    })
  );

  // ---------- Admin Dashboard, Stocktaking & Daily Commission Report ----------

  app.get(
    '/api/dashboard',
    requireAuth,
    requireAdmin,
    asyncHandler(async (_req: AuthedRequest, res: Response) => {
      res.json(await buildDashboardData());
    })
  );

  app.get(
    '/api/stocktaking',
    requireAuth,
    requireAdmin,
    asyncHandler(async (_req: AuthedRequest, res: Response) => {
      res.json({ rows: await buildStocktakingData() });
    })
  );

  app.put(
    '/api/stocktaking/:productId',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const productId = Number(req.params.productId);
      const actualCount = Math.floor(Number(req.body?.actual_count));

      if (!productId || Number.isNaN(actualCount) || actualCount < 0) {
        res.status(400).json({ error: 'يرجى إدخال العدد الفعلي الصحيح على الرف' });
        return;
      }
      const product = await dbGet('SELECT id FROM products WHERE id = ?', [productId]);
      if (!product) {
        res.status(404).json({ error: 'الصنف غير موجود' });
        return;
      }

      const now = new Date().toISOString();
      await dbRun(
        `INSERT INTO stocktaking_counts (product_id, actual_count, updated_by, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(product_id) DO UPDATE SET actual_count = excluded.actual_count, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        [productId, actualCount, actor.id, now]
      );

      broadcastSync(['stocktaking'], ['SUPER_ADMIN', 'ADMIN']);
      res.json({ saved: true });
    })
  );

  app.get(
    '/api/reports/commissions',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const dateParam =
        typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
          ? req.query.date
          : undefined;
      const fromParam =
        typeof req.query.fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.fromDate)
          ? req.query.fromDate
          : undefined;
      const toParam =
        typeof req.query.toDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.toDate)
          ? req.query.toDate
          : undefined;
      const monthParam =
        typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month)
          ? req.query.month
          : undefined;
      const yearParam =
        typeof req.query.year === 'string' && /^\d{4}$/.test(req.query.year) ? req.query.year : undefined;
      const periodParam =
        req.query.period === 'today' ||
        req.query.period === 'range' ||
        req.query.period === 'month' ||
        req.query.period === 'year' ||
        req.query.period === 'total'
          ? req.query.period
          : undefined;
      const sellerId = req.query.sellerId ? Number(req.query.sellerId) : undefined;
      res.json(
        await buildDailyCommissionReport({
          period: periodParam ?? 'today',
          date: dateParam ?? new Date().toISOString().slice(0, 10),
          fromDate: fromParam,
          toDate: toParam,
          month: monthParam,
          year: yearParam,
          sellerId: sellerId && !Number.isNaN(sellerId) ? sellerId : undefined,
        })
      );
    })
  );

  // ---------- Super Admin ONLY: Currency Exchange Rates & EGP Profit Cycle ----------

  app.get(
    '/api/exchange-rates',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (_req: AuthedRequest, res: Response) => {
      res.json({ rates: await listExchangeRates() });
    })
  );

  app.put(
    '/api/exchange-rates',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const items: Array<{ currency_name?: unknown; rate_to_egp?: unknown }> = Array.isArray(req.body?.rates)
        ? req.body.rates
        : [{ currency_name: req.body?.currency_name, rate_to_egp: req.body?.rate_to_egp }];

      const parsedOps: Array<{ cname: string; rateNum: number | null }> = [];
      for (const item of items) {
        const cname = sanitizeCurrencyName(String(item?.currency_name ?? ''));
        if (!cname || cname === 'جنيه مصري') continue;
        const rateRaw = item?.rate_to_egp;
        if (rateRaw === '' || rateRaw === null || rateRaw === undefined || Number(rateRaw) <= 0) {
          parsedOps.push({ cname, rateNum: null });
          continue;
        }
        const rateNum = Number(rateRaw);
        if (!Number.isFinite(rateNum) || rateNum <= 0) {
          res.status(400).json({ error: `سعر الصرف المدخل لعملة "${cname}" غير صالح` });
          return;
        }
        parsedOps.push({ cname, rateNum });
      }

      const now = new Date().toISOString();
      await withTransaction(async (tx) => {
        for (const op of parsedOps) {
          if (op.rateNum === null) {
            await tx.run('DELETE FROM currency_exchange_rates WHERE currency_name = ?', [op.cname]);
          } else {
            await tx.run(
              `INSERT INTO currency_exchange_rates (currency_name, rate_to_egp, updated_by, updated_at)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(currency_name) DO UPDATE SET rate_to_egp = excluded.rate_to_egp, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
              [op.cname, op.rateNum, actor.id, now]
            );
          }
        }
      });

      broadcastSync(['exchange_rates', 'stocktaking', 'reports'], ['SUPER_ADMIN']);
      res.json({ rates: await listExchangeRates() });
    })
  );

  app.get(
    '/api/super-admin/profit-summary',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const dateParam =
        typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
          ? req.query.date
          : undefined;
      const fromParam =
        typeof req.query.fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.fromDate)
          ? req.query.fromDate
          : undefined;
      const toParam =
        typeof req.query.toDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.toDate)
          ? req.query.toDate
          : undefined;
      const monthParam =
        typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month)
          ? req.query.month
          : undefined;
      const yearParam =
        typeof req.query.year === 'string' && /^\d{4}$/.test(req.query.year) ? req.query.year : undefined;
      const periodParam =
        req.query.period === 'today' ||
        req.query.period === 'range' ||
        req.query.period === 'month' ||
        req.query.period === 'year' ||
        req.query.period === 'total'
          ? req.query.period
          : undefined;
      const sellerId = req.query.sellerId ? Number(req.query.sellerId) : undefined;
      res.json(
        await buildSuperAdminProfitSummary({
          date: dateParam,
          fromDate: fromParam,
          toDate: toParam,
          month: monthParam,
          year: yearParam,
          period: periodParam ?? 'today',
          sellerId: sellerId && !Number.isNaN(sellerId) ? sellerId : undefined,
        })
      );
    })
  );

  app.get(
    '/api/super-admin/expenses',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const date =
        typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : undefined;
      const fromDate =
        typeof req.query.fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.fromDate)
          ? req.query.fromDate
          : undefined;
      const toDate =
        typeof req.query.toDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.toDate)
          ? req.query.toDate
          : undefined;
      const month =
        typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : undefined;
      const year = typeof req.query.year === 'string' && /^\d{4}$/.test(req.query.year) ? req.query.year : undefined;
      res.json({ expenses: await listBazaarExpenses({ date, fromDate, toDate, month, year }) });
    })
  );

  app.post(
    '/api/super-admin/expenses',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const groupTitle = String(req.body?.group_title ?? '').trim() || 'مصروفات عامة';
      const expenseDateRaw = String(req.body?.expense_date ?? '').trim();

      if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDateRaw)) {
        res.status(400).json({ error: 'يرجى تحديد تاريخ المصروف بشكل صحيح' });
        return;
      }

      const rawItems: Array<{
        title?: unknown;
        category?: unknown;
        amount_egp?: unknown;
        notes?: unknown;
      }> = Array.isArray(req.body?.items)
        ? req.body.items
        : [
            {
              title: req.body?.title,
              category: req.body?.category,
              amount_egp: req.body?.amount_egp,
              notes: req.body?.notes,
            },
          ];

      if (rawItems.length === 0) {
        res.status(400).json({ error: 'يرجى إضافة بند مصروف واحد على الأقل' });
        return;
      }

      const validated: Array<{ title: string; category: string; amountEgp: number; notes: string | null }> = [];
      for (const item of rawItems) {
        const title = String(item?.title ?? '').trim();
        const category = String(item?.category ?? 'مصروفات تشغيلية').trim() || 'مصروفات تشغيلية';
        const amountEgp = Number(item?.amount_egp ?? 0);
        const notes = String(item?.notes ?? '').trim();

        if (!title) {
          res.status(400).json({ error: 'يرجى كتابة اسم البند لكل مصروف (مثل: إيجار أو كهرباء أو نظافة)' });
          return;
        }
        if (!Number.isFinite(amountEgp) || amountEgp <= 0) {
          res.status(400).json({ error: `يرجى إدخال قيمة صحيحة لبند "${title}" بالجنيه المصري` });
          return;
        }
        validated.push({
          title,
          category,
          amountEgp: Number(amountEgp.toFixed(2)),
          notes: notes || null,
        });
      }

      const now = new Date().toISOString();
      const insertedIds = await withTransaction(async (tx) => {
        const ids: number[] = [];
        for (const v of validated) {
          const id = await tx.insert(
            `INSERT INTO bazaar_expenses (group_title, title, category, amount_egp, expense_date, notes, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [groupTitle, v.title, v.category, v.amountEgp, expenseDateRaw, v.notes, actor.id, now]
          );
          ids.push(id);
        }
        return ids;
      });

      broadcastSync(['expenses', 'stocktaking', 'reports'], ['SUPER_ADMIN']);
      const placeholders = insertedIds.map(() => '?').join(',');
      const createdRows = await dbAll(
        `SELECT * FROM bazaar_expenses WHERE id IN (${placeholders}) ORDER BY id ASC`,
        insertedIds
      );
      res.status(201).json({ expenses: createdRows, expense: createdRows[0] });
    })
  );

  app.delete(
    '/api/super-admin/expenses/:id',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const expenseId = Number(req.params.id);
      const existing = await dbGet('SELECT id FROM bazaar_expenses WHERE id = ?', [expenseId]);
      if (!existing) {
        res.status(404).json({ error: 'المصروف غير موجود' });
        return;
      }
      await dbRun('DELETE FROM bazaar_expenses WHERE id = ?', [expenseId]);
      broadcastSync(['expenses', 'stocktaking', 'reports'], ['SUPER_ADMIN']);
      res.json({ deleted: true });
    })
  );

  app.post(
    '/api/super-admin/expenses/bulk-delete',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
      const ids: number[] = Array.from(
        new Set(
          rawIds
            .map((v: unknown) => Number(v))
            .filter((n: number) => Number.isInteger(n) && n > 0)
        )
      );
      if (ids.length === 0) {
        res.status(400).json({ error: 'يرجى تحديد بند واحد على الأقل للحذف' });
        return;
      }
      const placeholders = ids.map(() => '?').join(',');
      await dbRun(`DELETE FROM bazaar_expenses WHERE id IN (${placeholders})`, ids);
      broadcastSync(['expenses', 'stocktaking', 'reports'], ['SUPER_ADMIN']);
      res.json({ deleted: true, deletedCount: ids.length });
    })
  );

  // ---------- Operational Notes & Live Chat ----------

  app.get(
    '/api/notes',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      if (actor.role === 'SELLER' && !actor.custom_permissions.can_use_notes_chat) {
        res.status(403).json({ error: 'ليس لديك صلاحية الملاحظات والمحادثة الفورية' });
        return;
      }
      res.json({ notes: await listNotesForUser(actor.role, actor.id) });
    })
  );

  app.post(
    '/api/notes',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      if (actor.role === 'SELLER' && !actor.custom_permissions.can_use_notes_chat) {
        res.status(403).json({ error: 'ليس لديك صلاحية كتابة الملاحظات' });
        return;
      }
      const content = String(req.body?.content ?? '').trim();
      if (!content) {
        res.status(400).json({ error: 'يرجى كتابة نص الملاحظة' });
        return;
      }

      let targetUserId: number | null = null;
      if (actor.role === 'SUPER_ADMIN' || actor.role === 'ADMIN') {
        if (
          req.body?.target_user_id !== null &&
          req.body?.target_user_id !== undefined &&
          req.body?.target_user_id !== ''
        ) {
          targetUserId = Number(req.body.target_user_id);
          const targetUser = await getUserById(targetUserId);
          if (!targetUser) {
            res.status(404).json({ error: 'البائع المحدد غير موجود' });
            return;
          }
        }
      }

      const now = new Date().toISOString();
      const noteId = await dbInsert(
        'INSERT INTO notes (author_id, target_user_id, content, is_read, created_at) VALUES (?, ?, ?, 0, ?)',
        [actor.id, targetUserId, content, now]
      );

      if (actor.role === 'SELLER') {
        const noteNotif = await insertActivityNotification({
          kind: 'NOTE',
          title: `ملاحظة تشغيلية من ${actor.name}`,
          message: content,
          actorId: actor.id,
          targetRole: 'ADMIN',
          refId: noteId,
          createdAt: now,
        });
        await sendNotification(noteNotif, (m) => m.role === 'SUPER_ADMIN' || m.role === 'ADMIN');
      } else {
        const noteNotif = await insertActivityNotification({
          kind: 'NOTE',
          title: `توجيه من الإدارة (${actor.name})`,
          message: content,
          actorId: actor.id,
          targetRole: targetUserId !== null ? 'USER' : 'ALL',
          targetUserId,
          refId: noteId,
          createdAt: now,
        });
        await sendNotification(
          noteNotif,
          (m) => (targetUserId !== null ? m.userId === targetUserId : m.userId !== actor.id)
        );
      }

      broadcastSync(['notes', 'alerts']);
      res.status(201).json({ id: noteId });
    })
  );

  app.post(
    '/api/notes/:id/read',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const noteId = Number(req.params.id);
      const note = await dbGet('SELECT id FROM notes WHERE id = ?', [noteId]);
      if (!note) {
        res.status(404).json({ error: 'الملاحظة غير موجودة' });
        return;
      }

      const now = new Date().toISOString();
      await dbRun(
        'INSERT INTO note_reads (note_id, user_id, read_at) VALUES (?, ?, ?) ON CONFLICT(note_id, user_id) DO NOTHING',
        [noteId, actor.id, now]
      );
      await dbRun('UPDATE notes SET is_read = 1 WHERE id = ?', [noteId]);

      broadcastSync(['notes', 'alerts']);
      res.json({ is_read: true });
    })
  );

  const removeChatAttachmentFile = async (attachmentUrl: string | null | undefined): Promise<void> => {
    if (!attachmentUrl || !attachmentUrl.startsWith('/api/chat/attachments/')) return;
    const safeKey = path.basename(attachmentUrl);
    if (!safeKey || safeKey === '.' || safeKey === '..') return;
    await dbRun("DELETE FROM stored_files WHERE file_key = ? AND scope = 'chat'", [safeKey]);
    const baseDir = path.resolve(getChatUploadsDir());
    const fullPath = path.resolve(baseDir, safeKey);
    if (fullPath.startsWith(baseDir + path.sep) && fs.existsSync(fullPath)) {
      try {
        fs.unlinkSync(fullPath);
      } catch {
        // ignore
      }
    }
  };

  app.get(
    '/api/chat/threads',
    requireAuth,
    requireAdmin,
    asyncHandler(async (_req: AuthedRequest, res: Response) => {
      res.json({ threads: await listAllChatThreadsForAdmin() });
    })
  );

  app.get(
    '/api/chat',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      if (actor.role === 'SELLER' && !actor.custom_permissions.can_use_notes_chat) {
        res.status(403).json({ error: 'ليس لديك صلاحية المحادثة الفورية' });
        return;
      }

      const userARaw = req.query.userA;
      const userBRaw = req.query.userB;
      if (userARaw !== undefined && userBRaw !== undefined) {
        if (actor.role !== 'SUPER_ADMIN' && actor.role !== 'ADMIN') {
          res.status(403).json({ error: 'غير مصرح لك بالاطلاع على محادثات الآخرين' });
          return;
        }
        const userAId = Number(userARaw);
        const userBId = Number(userBRaw);
        if (!Number.isFinite(userAId) || !Number.isFinite(userBId) || userAId <= 0 || userBId <= 0) {
          res.status(400).json({ error: 'معرفا طرفي المحادثة غير صالحين' });
          return;
        }
        res.json({ messages: await listPairChatMessagesForAdmin(userAId, userBId) });
        return;
      }

      const peerRaw = req.query.peerId;
      const peerId = peerRaw !== undefined && peerRaw !== '' && peerRaw !== 'group' ? Number(peerRaw) : null;
      const now = new Date().toISOString();
      let updatedUnread = false;

      if (peerId !== null && !Number.isNaN(peerId)) {
        const info = await dbRun(
          'UPDATE chat_messages SET is_read = 1 WHERE sender_id = ? AND receiver_id = ? AND is_read = 0',
          [peerId, actor.id]
        );
        if (info.changes > 0) updatedUnread = true;

        const maxPeerRow = await dbGet<{ max_id: number }>(
          `SELECT COALESCE(MAX(id), 0) AS max_id FROM chat_messages
           WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)`,
          [actor.id, peerId, peerId, actor.id]
        );
        await dbRun(
          `INSERT INTO chat_reads (user_id, thread_key, last_read_id, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, thread_key) DO UPDATE SET last_read_id = ${sqlGreatest(
             'chat_reads.last_read_id',
             'excluded.last_read_id'
           )}, updated_at = excluded.updated_at`,
          [actor.id, `peer:${peerId}`, Number(maxPeerRow?.max_id ?? 0), now]
        );
      } else {
        const maxGroupRow = await dbGet<{ max_id: number }>(
          'SELECT COALESCE(MAX(id), 0) AS max_id FROM chat_messages WHERE receiver_id IS NULL'
        );
        const maxGroupId = Number(maxGroupRow?.max_id ?? 0);
        const prevReadRow = await dbGet<{ last_read_id: number }>(
          "SELECT last_read_id FROM chat_reads WHERE user_id = ? AND thread_key = 'group'",
          [actor.id]
        );
        if (maxGroupId > Number(prevReadRow?.last_read_id ?? 0)) {
          updatedUnread = true;
        }
        await dbRun(
          `INSERT INTO chat_reads (user_id, thread_key, last_read_id, updated_at)
           VALUES (?, 'group', ?, ?)
           ON CONFLICT(user_id, thread_key) DO UPDATE SET last_read_id = ${sqlGreatest(
             'chat_reads.last_read_id',
             'excluded.last_read_id'
           )}, updated_at = excluded.updated_at`,
          [actor.id, maxGroupId, now]
        );
      }

      if (updatedUnread) {
        broadcastSync(['alerts'], undefined, [actor.id]);
      }
      res.json({ messages: await listChatMessages(actor.id, peerId) });
    })
  );

  app.post(
    '/api/chat',
    requireAuth,
    (req: AuthedRequest, res: Response, next: NextFunction) => {
      chatUpload.single('file')(req, res, (err: unknown) => {
        if (err) {
          const msg =
            typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === 'LIMIT_FILE_SIZE'
              ? 'حجم الملف يتجاوز الحد الأقصى المسموح به (15 ميجابايت)'
              : 'تعذر رفع الملف المرفق، يرجى المحاولة مرة أخرى';
          res.status(400).json({ error: msg });
          return;
        }
        next();
      });
    },
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      if (actor.role === 'SELLER' && !actor.custom_permissions.can_use_notes_chat) {
        res.status(403).json({ error: 'ليس لديك صلاحية المحادثة الفورية' });
        return;
      }

      const message = String(req.body?.message ?? '').trim();
      const uploadedFile = req.file;
      if (!message && !uploadedFile) {
        res.status(400).json({ error: 'يرجى كتابة رسالة أو إرفاق ملف أو صورة' });
        return;
      }

      const receiverRaw = req.body?.receiver_id;
      const receiverId =
        receiverRaw !== undefined && receiverRaw !== null && receiverRaw !== '' && receiverRaw !== 'group'
          ? Number(receiverRaw)
          : null;

      if (receiverId !== null && (Number.isNaN(receiverId) || !(await getUserById(receiverId)))) {
        res.status(404).json({ error: 'المستلم غير موجود' });
        return;
      }

      const replyToRaw = req.body?.reply_to_id;
      let replyToId: number | null =
        replyToRaw !== undefined && replyToRaw !== null && replyToRaw !== '' ? Number(replyToRaw) : null;
      if (replyToId !== null) {
        if (Number.isNaN(replyToId) || replyToId <= 0) {
          replyToId = null;
        } else {
          const parentMsg = await dbGet<{ id: number; sender_id: number; receiver_id: number | null }>(
            'SELECT id, sender_id, receiver_id FROM chat_messages WHERE id = ?',
            [replyToId]
          );
          const sameThread =
            parentMsg &&
            (receiverId === null
              ? parentMsg.receiver_id === null
              : (parentMsg.sender_id === actor.id && parentMsg.receiver_id === receiverId) ||
                (parentMsg.sender_id === receiverId && parentMsg.receiver_id === actor.id));
          if (!sameThread) {
            replyToId = null;
          }
        }
      }

      let attachmentName: string | null = null;
      let attachmentType: string | null = null;
      let attachmentUrl: string | null = null;
      let attachmentSize: number | null = null;

      if (uploadedFile) {
        const cleanOrig = decodeOriginalFilename(uploadedFile.originalname || 'attachment');
        const ext = path
          .extname(cleanOrig)
          .replace(/[^a-zA-Z0-9.]/g, '')
          .slice(0, 12)
          .toLowerCase();
        const fileKey = `${crypto.randomUUID()}${ext}`;
        const mime = uploadedFile.mimetype || 'application/octet-stream';
        await saveUploadedFileToDb('chat', fileKey, mime, cleanOrig, uploadedFile.buffer);

        attachmentName = cleanOrig;
        attachmentType = mime;
        attachmentUrl = `/api/chat/attachments/${fileKey}`;
        attachmentSize = Number(uploadedFile.size ?? uploadedFile.buffer.length);
      }

      const now = new Date().toISOString();
      const chatId = await dbInsert(
        `INSERT INTO chat_messages (sender_id, receiver_id, message, reply_to_id, attachment_name, attachment_type, attachment_url, attachment_size, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [
          actor.id,
          receiverId,
          message,
          replyToId,
          attachmentName,
          attachmentType,
          attachmentUrl,
          attachmentSize,
          now,
        ]
      );

      const threadKey = receiverId === null ? 'group' : `peer:${receiverId}`;
      await dbRun(
        `INSERT INTO chat_reads (user_id, thread_key, last_read_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, thread_key) DO UPDATE SET last_read_id = ${sqlGreatest(
           'chat_reads.last_read_id',
           'excluded.last_read_id'
         )}, updated_at = excluded.updated_at`,
        [actor.id, threadKey, chatId, now]
      );

      const notifPreview = message
        ? attachmentName
          ? `${attachmentType?.startsWith('image/') ? '📷' : '📎'} ${message}`
          : message
        : attachmentType?.startsWith('image/')
          ? '📷 أرسل صورة جديدة'
          : `📎 أرسل ملفاً: ${attachmentName ?? 'مرفق'}`;

      await sendNotification(
        {
          id: `active-chat-${chatId}`,
          kind: 'CHAT',
          title: receiverId === null ? `رسالة في المجموعة من ${actor.name}` : `رسالة مباشرة من ${actor.name}`,
          message: notifPreview,
          created_at: now,
          peer_id: receiverId === null ? 'group' : actor.id,
          ref_id: chatId,
        },
        (m) => m.userId !== actor.id && (receiverId === null || m.userId === receiverId)
      );

      broadcastSync(['chat', 'alerts']);
      res.status(201).json({ id: chatId });
    })
  );

  app.get(
    '/api/chat/settings',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      if (actor.role === 'SELLER' && !actor.custom_permissions.can_use_notes_chat) {
        res.status(403).json({ error: 'ليس لديك صلاحية المحادثة الفورية' });
        return;
      }
      res.json(await getChatAvatarSettings());
    })
  );

  app.post(
    '/api/chat/settings/avatar',
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res: Response, next: NextFunction) => {
      avatarUpload.single('avatar')(req, res, (err: unknown) => {
        if (err) {
          const errCode = typeof err === 'object' && err !== null && 'code' in err ? (err as { code?: string }).code : '';
          const errMsg = err instanceof Error ? err.message : '';
          if (errCode === 'LIMIT_FILE_SIZE') {
            res.status(400).json({ error: 'حجم الصورة يتجاوز الحد الأقصى (5 ميجابايت)' });
            return;
          }
          if (errMsg === 'INVALID_AVATAR_TYPE') {
            res.status(400).json({ error: 'يرجى اختيار صورة بصيغة JPG أو PNG أو WebP أو GIF فقط' });
            return;
          }
          res.status(400).json({ error: 'تعذر رفع الصورة، يرجى المحاولة مرة أخرى' });
          return;
        }
        next();
      });
    },
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const rawKind = String(req.query.kind || req.body?.kind || '').trim();
      if (rawKind !== 'group' && rawKind !== 'team' && rawKind !== 'shared') {
        res.status(400).json({ error: 'نوع الصورة غير صالح' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'يرجى اختيار صورة أولاً' });
        return;
      }

      const extMap: Record<string, string> = {
        'image/jpeg': '.jpg',
        'image/png': '.png',
        'image/webp': '.webp',
        'image/gif': '.gif',
      };
      const ext = extMap[req.file.mimetype] || '.jpg';
      const fileKey = `${crypto.randomUUID()}${ext}`;
      const origName = decodeOriginalFilename(req.file.originalname || `system-logo${ext}`);
      await saveUploadedFileToDb('system_logo', fileKey, req.file.mimetype, origName, req.file.buffer);

      const oldGroupUrl = await getAppSetting('group_avatar_url');
      const oldTeamUrl = await getAppSetting('team_avatar_url');
      const nextUrl = `/api/system/logo/${fileKey}`;
      await setAppSetting('group_avatar_url', nextUrl);
      await setAppSetting('team_avatar_url', nextUrl);
      await cleanupUnreferencedBrandingUrls([oldGroupUrl, oldTeamUrl]);

      broadcastSync(['system_settings', 'chat_settings', 'chat']);
      res.json(await getChatAvatarSettings());
    })
  );

  app.delete(
    '/api/chat/settings/avatar',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const rawKind = String(req.query.kind || req.body?.kind || '').trim();
      if (rawKind !== 'group' && rawKind !== 'team' && rawKind !== 'shared') {
        res.status(400).json({ error: 'نوع الصورة غير صالح' });
        return;
      }

      const oldGroupUrl = await getAppSetting('group_avatar_url');
      const oldTeamUrl = await getAppSetting('team_avatar_url');
      // Store empty string to mark the shared group/team avatar as explicitly cleared rather than falling back to system logo
      await setAppSetting('group_avatar_url', '');
      await setAppSetting('team_avatar_url', '');
      await cleanupUnreferencedBrandingUrls([oldGroupUrl, oldTeamUrl]);

      broadcastSync(['system_settings', 'chat_settings', 'chat']);
      res.json(await getChatAvatarSettings());
    })
  );

  // ---------- System Branding Settings & Factory Reset (Admin Only) ----------

  app.get(
    '/api/system/settings',
    asyncHandler(async (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      if (!getDbStatus().persistent) {
        res.json({
          system_name: DEFAULT_SYSTEM_NAME,
          system_logo_url: null,
          group_avatar_url: null,
          team_avatar_url: null,
          ...DEFAULT_THEME_COLORS,
        } satisfies SystemSettings);
        return;
      }
      await ensureDbReady();
      res.json(await getSystemSettings());
    })
  );

  app.get(
    '/api/system/logo/:fileKey',
    asyncHandler(async (req: Request, res: Response) => {
      const safeKey = path.basename(String(req.params.fileKey || ''));
      if (!safeKey || safeKey === '.' || safeKey === '..') {
        res.status(400).json({ error: 'معرف الشعار غير صالح' });
        return;
      }

      const dbFile = await dbGet<{ mime_type: string; data_base64: string }>(
        "SELECT mime_type, data_base64 FROM stored_files WHERE file_key = ? AND scope = 'system_logo'",
        [safeKey]
      );
      if (dbFile) {
        const buf = Buffer.from(dbFile.data_base64, 'base64');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('Content-Type', dbFile.mime_type || 'image/png');
        res.send(buf);
        return;
      }

      res.status(404).json({ error: 'شعار النظام غير موجود' });
    })
  );

  app.get(
    '/api/system/app-icon.png',
    asyncHandler(async (_req: Request, res: Response) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');

      if (getDbStatus().persistent) {
        await ensureDbReady();
        const raw192 = (await getAppSetting('system_logo_192_url'))?.trim() || '';
        const rawMain = (await getAppSetting('system_logo_url'))?.trim() || '';
        const targetUrl = raw192 || rawMain;
        if (targetUrl) {
          const safeKey = path.basename(targetUrl);
          if (safeKey && safeKey !== '.' && safeKey !== '..') {
            const dbFile = await dbGet<{ mime_type: string; data_base64: string }>(
              "SELECT mime_type, data_base64 FROM stored_files WHERE file_key = ? AND scope = 'system_logo'",
              [safeKey]
            );
            if (dbFile) {
              const buf = Buffer.from(dbFile.data_base64, 'base64');
              res.setHeader('Content-Type', dbFile.mime_type || 'image/png');
              res.send(buf);
              return;
            }
          }
        }
      }

      const distDir = process.env.DIST_DIR?.trim();
      const fallbackCandidates = [
        ...(distDir ? [path.resolve(distDir, 'pwa-192x192.png')] : []),
        path.resolve(process.cwd(), 'public', 'pwa-192x192.png'),
        path.resolve(process.cwd(), 'dist', 'pwa-192x192.png'),
      ];
      for (const fallbackPath of fallbackCandidates) {
        if (fs.existsSync(fallbackPath)) {
          res.setHeader('Content-Type', 'image/png');
          res.sendFile(fallbackPath);
          return;
        }
      }
      res.redirect(307, '/pwa-192x192.png');
    })
  );

  app.patch(
    '/api/system/settings',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const hasName = req.body?.system_name !== undefined;
      if (hasName) {
        const nextName = String(req.body?.system_name ?? '').trim();
        if (nextName.length < 2 || nextName.length > 80) {
          res.status(400).json({ error: 'يرجى إدخال اسم النظام بين حرفين و80 حرفاً' });
          return;
        }
        await setAppSetting('system_name', nextName);
      }

      if (req.body?.reset_theme === true) {
        await setAppSetting('theme_primary_color', null);
        await setAppSetting('theme_accent_color', null);
        await setAppSetting('theme_bg_color', null);
        await setAppSetting('invoice_primary_color', null);
        await setAppSetting('invoice_accent_color', null);
      } else {
        const colorKeys = [
          'theme_primary_color',
          'theme_accent_color',
          'theme_bg_color',
          'invoice_primary_color',
          'invoice_accent_color',
        ] as const;

        for (const k of colorKeys) {
          if (req.body?.[k] !== undefined) {
            const normalized = normalizeHexColorInput(req.body[k], DEFAULT_THEME_COLORS[k]);
            if (!normalized) {
              res.status(400).json({ error: 'يرجى اختيار كود لون صحيح بصيغة #RRGGBB' });
              return;
            }
            await setAppSetting(k, normalized);
          }
        }
      }

      broadcastSync(['system_settings', 'chat_settings', 'chat', 'reports', 'invoices']);
      res.json(await getSystemSettings());
    })
  );

  app.get('/api/app-version', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    try {
      const distDir = process.env.DIST_DIR?.trim() || path.resolve(process.cwd(), 'dist');
      const versionFile = path.resolve(distDir, 'app-version.json');
      if (fs.existsSync(versionFile)) {
        const raw = fs.readFileSync(versionFile, 'utf8');
        const parsed = JSON.parse(raw) as { buildId?: string; version?: string; builtAt?: string };
        res.json({
          buildId: typeof parsed.buildId === 'string' && parsed.buildId ? parsed.buildId : 'dev',
          version: typeof parsed.version === 'string' && parsed.version ? parsed.version : '1.0.0',
          builtAt: parsed.builtAt ?? null,
        });
        return;
      }
    } catch {
      // fall through to default dev payload
    }
    res.json({
      buildId: 'dev',
      version: '1.0.0',
      builtAt: null,
    });
  });

  type DesktopAssetInfo = {
    url: string;
    name: string;
    size: number | null;
  };

  type DesktopLatestPayload = {
    available: boolean;
    version: string | null;
    publishedAt: string | null;
    releasesUrl: string;
    assets: {
      win: DesktopAssetInfo | null;
      winPortable: DesktopAssetInfo | null;
      mac: DesktopAssetInfo | null;
      linux: DesktopAssetInfo | null;
    };
  };

  let desktopReleaseCache: { payload: DesktopLatestPayload; expiresAt: number } | null = null;

  const sanitizeDownloadUrl = (raw: string | undefined): string | null => {
    const trimmed = raw?.trim();
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
      return null;
    } catch {
      return null;
    }
  };

  app.get('/api/desktop/latest', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    const now = Date.now();
    if (desktopReleaseCache && desktopReleaseCache.expiresAt > now) {
      res.json(desktopReleaseCache.payload);
      return;
    }

    const rawRepo = process.env.DESKTOP_RELEASE_REPO?.trim() || 'ajaybyzaher11-cloud/Pos';
    const repo = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(rawRepo) ? rawRepo : 'ajaybyzaher11-cloud/Pos';
    const releasesUrl =
      sanitizeDownloadUrl(process.env.DESKTOP_RELEASES_PAGE_URL) || `https://github.com/${repo}/releases`;

    const envWin = sanitizeDownloadUrl(process.env.DESKTOP_DOWNLOAD_URL_WIN);
    const envWinPortable = sanitizeDownloadUrl(process.env.DESKTOP_DOWNLOAD_URL_WIN_PORTABLE);
    const envMac = sanitizeDownloadUrl(process.env.DESKTOP_DOWNLOAD_URL_MAC);
    const envLinux = sanitizeDownloadUrl(process.env.DESKTOP_DOWNLOAD_URL_LINUX);

    const payload: DesktopLatestPayload = {
      available: false,
      version: null,
      publishedAt: null,
      releasesUrl,
      assets: {
        win: envWin ? { url: envWin, name: 'Windows Installer', size: null } : null,
        winPortable: envWinPortable ? { url: envWinPortable, name: 'Windows Portable', size: null } : null,
        mac: envMac ? { url: envMac, name: 'macOS Installer', size: null } : null,
        linux: envLinux ? { url: envLinux, name: 'Linux AppImage', size: null } : null,
      },
    };

    const hasAllEnvOverrides = Boolean(
      payload.assets.win && payload.assets.mac && payload.assets.linux
    );

    if (!hasAllEnvOverrides) {
      try {
        const ghHeaders: Record<string, string> = {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'POS-Desktop-Checker',
        };
        if (process.env.GITHUB_TOKEN?.trim()) {
          ghHeaders.Authorization = `Bearer ${process.env.GITHUB_TOKEN.trim()}`;
        }
        const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
          headers: ghHeaders,
          signal: AbortSignal.timeout(4500),
        });

        if (response.ok) {
          const data = (await response.json()) as {
            tag_name?: string;
            published_at?: string;
            html_url?: string;
            assets?: Array<{
              name?: string;
              browser_download_url?: string;
              size?: number;
            }>;
          };

          if (typeof data.tag_name === 'string' && data.tag_name.trim()) {
            payload.version = data.tag_name.trim();
          }
          if (typeof data.published_at === 'string' && data.published_at.trim()) {
            payload.publishedAt = data.published_at.trim();
          }
          const validReleasePage = sanitizeDownloadUrl(data.html_url);
          if (validReleasePage) {
            payload.releasesUrl = validReleasePage;
          }

          const rawAssets = Array.isArray(data.assets)
            ? data.assets
                .filter((a) => typeof a?.name === 'string' && sanitizeDownloadUrl(a?.browser_download_url))
                .map((a) => ({
                  name: a.name!.trim(),
                  url: sanitizeDownloadUrl(a.browser_download_url)!,
                  size: typeof a.size === 'number' && Number.isFinite(a.size) ? a.size : null,
                }))
            : [];

          if (!payload.assets.win) {
            payload.assets.win =
              rawAssets.find((a) => /\.exe$/i.test(a.name) && /setup|installer/i.test(a.name)) ||
              rawAssets.find((a) => /\.exe$/i.test(a.name) && !/portable/i.test(a.name)) ||
              null;
          }
          if (!payload.assets.winPortable) {
            const portable = rawAssets.find((a) => /\.exe$/i.test(a.name) && /portable/i.test(a.name)) || null;
            if (portable && portable.url !== payload.assets.win?.url) {
              payload.assets.winPortable = portable;
            }
          }
          if (!payload.assets.mac) {
            payload.assets.mac =
              rawAssets.find((a) => /\.dmg$/i.test(a.name)) ||
              rawAssets.find((a) => /\.zip$/i.test(a.name) && /mac|darwin|arm64|x64/i.test(a.name)) ||
              null;
          }
          if (!payload.assets.linux) {
            payload.assets.linux =
              rawAssets.find((a) => /\.appimage$/i.test(a.name)) ||
              rawAssets.find((a) => /\.deb$/i.test(a.name)) ||
              null;
          }
        }
      } catch {
        // Ignore transient network errors and return graceful unavailable state
      }
    }

    payload.available = Boolean(
      payload.assets.win || payload.assets.winPortable || payload.assets.mac || payload.assets.linux
    );

    desktopReleaseCache = {
      payload,
      expiresAt: now + (payload.available ? 5 * 60 * 1000 : 60 * 1000),
    };

    res.json(payload);
  });

  const sendDynamicManifest = asyncHandler(async (_req: Request, res: Response) => {
    let sys: SystemSettings = {
      system_name: DEFAULT_SYSTEM_NAME,
      system_logo_url: null,
      group_avatar_url: null,
      team_avatar_url: null,
      ...DEFAULT_THEME_COLORS,
    };
    let logo192Url: string | null = null;
    let logoMaskableUrl: string | null = null;
    let primaryMime = 'image/png';

    if (getDbStatus().persistent) {
      await ensureDbReady();
      sys = await getSystemSettings();
      const raw192 = await getAppSetting('system_logo_192_url');
      const rawMaskable = await getAppSetting('system_logo_maskable_url');
      logo192Url = raw192 && raw192.length > 0 ? raw192 : null;
      logoMaskableUrl = rawMaskable && rawMaskable.length > 0 ? rawMaskable : null;

      if (sys.system_logo_url) {
        const safeKey = path.basename(sys.system_logo_url);
        const fileRow = await dbGet<{ mime_type?: string }>(
          "SELECT mime_type FROM stored_files WHERE file_key = ? AND scope = 'system_logo'",
          [safeKey]
        );
        if (fileRow?.mime_type) {
          primaryMime = fileRow.mime_type;
        }
      }
    }

    const resolvedName = sys.system_name?.trim() || DEFAULT_SYSTEM_NAME;
    const monochromeBadgeEntry =
      sys.system_logo_url && sys.system_logo_badge_url
        ? [
            {
              src: sys.system_logo_badge_url,
              sizes: '192x192',
              type: 'image/png',
              purpose: 'monochrome',
            },
          ]
        : [
            {
              src: '/notif-badge.png',
              sizes: '96x96',
              type: 'image/png',
              purpose: 'monochrome',
            },
          ];

    const icons = sys.system_logo_url
      ? logo192Url && logoMaskableUrl
        ? [
            {
              src: logo192Url,
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: sys.system_logo_url,
              sizes: '512x512',
              type: primaryMime,
              purpose: 'any',
            },
            {
              src: logoMaskableUrl,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
            ...monochromeBadgeEntry,
          ]
        : [
            {
              src: sys.system_logo_url,
              sizes: '192x192 512x512',
              type: primaryMime,
              purpose: 'any',
            },
            {
              src: sys.system_logo_url,
              sizes: '512x512',
              type: primaryMime,
              purpose: 'maskable',
            },
            ...monochromeBadgeEntry,
          ]
      : [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
          ...monochromeBadgeEntry,
        ];

    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.send(
      JSON.stringify(
        {
          id: '/',
          name: resolvedName,
          short_name: resolvedName,
          description:
            resolvedName === DEFAULT_SYSTEM_NAME
              ? 'تطبيق إدارة المبيعات والمخزون والتنبيهات الفورية.'
              : `تطبيق إدارة المبيعات والمخزون والتنبيهات الفورية لـ ${resolvedName}.`,
          theme_color: sys.theme_primary_color || DEFAULT_THEME_COLORS.theme_primary_color,
          background_color: sys.theme_bg_color || DEFAULT_THEME_COLORS.theme_bg_color,
          display: 'standalone',
          orientation: 'any',
          dir: 'rtl',
          lang: 'ar',
          start_url: '/?source=pwa',
          scope: '/',
          icons,
        },
        null,
        2
      )
    );
  });

  app.get('/api/manifest.webmanifest', sendDynamicManifest);
  app.get('/manifest.webmanifest', sendDynamicManifest);

  app.post(
    '/api/system/settings/logo',
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res: Response, next: NextFunction) => {
      avatarUpload.fields([
        { name: 'logo', maxCount: 1 },
        { name: 'logo_192', maxCount: 1 },
        { name: 'logo_maskable', maxCount: 1 },
        { name: 'logo_badge', maxCount: 1 },
      ])(req, res, (err: unknown) => {
        if (err) {
          const errCode = typeof err === 'object' && err !== null && 'code' in err ? (err as { code?: string }).code : '';
          const errMsg = err instanceof Error ? err.message : '';
          if (errCode === 'LIMIT_FILE_SIZE') {
            res.status(400).json({ error: 'حجم صورة الشعار يتجاوز الحد الأقصى (5 ميجابايت)' });
            return;
          }
          if (errMsg === 'INVALID_AVATAR_TYPE') {
            res.status(400).json({ error: 'يرجى اختيار صورة بصيغة JPG أو PNG أو WebP أو GIF فقط' });
            return;
          }
          res.status(400).json({ error: 'تعذر رفع شعار النظام، يرجى المحاولة مرة أخرى' });
          return;
        }
        next();
      });
    },
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const filesMap = (req.files && !Array.isArray(req.files) ? req.files : {}) as Record<
        string,
        Express.Multer.File[] | undefined
      >;
      const mainFile = filesMap.logo?.[0] ?? req.file;
      if (!mainFile) {
        res.status(400).json({ error: 'يرجى اختيار صورة للشعار أولاً' });
        return;
      }

      const extMap: Record<string, string> = {
        'image/jpeg': '.jpg',
        'image/png': '.png',
        'image/webp': '.webp',
        'image/gif': '.gif',
      };
      const ext = extMap[mainFile.mimetype] || '.png';
      const fileKey = `${crypto.randomUUID()}${ext}`;
      const origName = decodeOriginalFilename(mainFile.originalname || `system-logo${ext}`);
      await saveUploadedFileToDb('system_logo', fileKey, mainFile.mimetype, origName, mainFile.buffer);

      let next192Url: string | null = null;
      const file192 = filesMap.logo_192?.[0];
      if (file192) {
        const ext192 = extMap[file192.mimetype] || '.png';
        const key192 = `${crypto.randomUUID()}${ext192}`;
        await saveUploadedFileToDb('system_logo', key192, file192.mimetype, `system-logo-192${ext192}`, file192.buffer);
        next192Url = `/api/system/logo/${key192}`;
      }

      let nextMaskableUrl: string | null = null;
      const fileMaskable = filesMap.logo_maskable?.[0];
      if (fileMaskable) {
        const extMask = extMap[fileMaskable.mimetype] || '.png';
        const keyMask = `${crypto.randomUUID()}${extMask}`;
        await saveUploadedFileToDb(
          'system_logo',
          keyMask,
          fileMaskable.mimetype,
          `system-logo-maskable${extMask}`,
          fileMaskable.buffer
        );
        nextMaskableUrl = `/api/system/logo/${keyMask}`;
      }

      let nextBadgeUrl: string | null = null;
      const fileBadge = filesMap.logo_badge?.[0];
      if (fileBadge) {
        const extBadge = extMap[fileBadge.mimetype] || '.png';
        const keyBadge = `${crypto.randomUUID()}${extBadge}`;
        await saveUploadedFileToDb(
          'system_logo',
          keyBadge,
          fileBadge.mimetype,
          `system-logo-badge${extBadge}`,
          fileBadge.buffer
        );
        nextBadgeUrl = `/api/system/logo/${keyBadge}`;
      }

      const syncGroups = String(req.query.sync_groups ?? req.body?.sync_groups ?? 'true') !== 'false';
      const oldUrls = [
        await getAppSetting('system_logo_url'),
        await getAppSetting('system_logo_192_url'),
        await getAppSetting('system_logo_maskable_url'),
        await getAppSetting('system_logo_badge_url'),
        ...(syncGroups
          ? [await getAppSetting('group_avatar_url'), await getAppSetting('team_avatar_url')]
          : []),
      ];

      const nextUrl = `/api/system/logo/${fileKey}`;
      await setAppSetting('system_logo_url', nextUrl);
      await setAppSetting('system_logo_192_url', next192Url);
      await setAppSetting('system_logo_maskable_url', nextMaskableUrl);
      await setAppSetting('system_logo_badge_url', nextBadgeUrl);
      if (syncGroups) {
        await setAppSetting('group_avatar_url', nextUrl);
        await setAppSetting('team_avatar_url', nextUrl);
      }
      await cleanupUnreferencedBrandingUrls(oldUrls);

      broadcastSync(['system_settings', 'chat_settings', 'chat']);
      res.json(await getSystemSettings());
    })
  );

  app.post(
    '/api/system/settings/logo-badge',
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res: Response, next: NextFunction) => {
      avatarUpload.single('logo_badge')(req, res, (err: unknown) => {
        if (err) {
          res.status(400).json({ error: 'تعذر حفظ شارة إشعارات التطبيق' });
          return;
        }
        next();
      });
    },
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const fileBadge = req.file;
      if (!fileBadge) {
        res.status(400).json({ error: 'ملف شارة الإشعار مفقود' });
        return;
      }
      const expectedLogoUrl = String(req.body?.for_logo_url ?? '').trim();
      const currentLogoUrl = (await getAppSetting('system_logo_url'))?.trim() || '';
      if (!currentLogoUrl || (expectedLogoUrl && expectedLogoUrl !== currentLogoUrl)) {
        res.json(await getSystemSettings());
        return;
      }
      const keyBadge = `${crypto.randomUUID()}.png`;
      await saveUploadedFileToDb(
        'system_logo',
        keyBadge,
        fileBadge.mimetype || 'image/png',
        'system-logo-badge.png',
        fileBadge.buffer
      );
      const oldBadgeUrl = await getAppSetting('system_logo_badge_url');
      await setAppSetting('system_logo_badge_url', `/api/system/logo/${keyBadge}`);
      await cleanupUnreferencedBrandingUrls([oldBadgeUrl]);
      broadcastSync(['system_settings']);
      res.json(await getSystemSettings());
    })
  );

  app.delete(
    '/api/system/settings/logo',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const syncGroups = String(req.query.sync_groups ?? req.body?.sync_groups ?? 'false') === 'true';
      const oldUrls = [
        await getAppSetting('system_logo_url'),
        await getAppSetting('system_logo_192_url'),
        await getAppSetting('system_logo_maskable_url'),
        await getAppSetting('system_logo_badge_url'),
        ...(syncGroups
          ? [await getAppSetting('group_avatar_url'), await getAppSetting('team_avatar_url')]
          : []),
      ];

      await setAppSetting('system_logo_url', '');
      await setAppSetting('system_logo_192_url', null);
      await setAppSetting('system_logo_maskable_url', null);
      await setAppSetting('system_logo_badge_url', null);
      if (syncGroups) {
        await setAppSetting('group_avatar_url', '');
        await setAppSetting('team_avatar_url', '');
      }
      await cleanupUnreferencedBrandingUrls(oldUrls);

      broadcastSync(['system_settings', 'chat_settings', 'chat']);
      res.json(await getSystemSettings());
    })
  );

  app.post(
    '/api/system/factory-reset',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const password = String(req.body?.password ?? '');
      const confirmReset = req.body?.confirm_reset === true;

      if (!confirmReset) {
        res.status(400).json({ error: 'يرجى تأكيد عملية إعادة ضبط النظام بالكامل أولاً' });
        return;
      }
      if (!password) {
        res.status(400).json({ error: 'يرجى إدخال كلمة مرور حسابك لتأكيد إعادة ضبط النظام' });
        return;
      }

      const dbUser = await getUserById(actor.id);
      if (!dbUser || !verifyPassword(password, dbUser.password_hash)) {
        res.status(403).json({ error: 'كلمة المرور غير صحيحة، تعذر تنفيذ تصفير النظام' });
        return;
      }

      const userRows = await dbAll<{ id: number }>('SELECT id FROM users');
      const now = new Date().toISOString();

      await withTransaction(async (tx) => {
        if (isPostgres()) {
          await tx.exec(
            `TRUNCATE TABLE
              activity_notifications,
              user_dismissed_alerts,
              user_notification_cursors,
              chat_reads,
              chat_messages,
              note_reads,
              notes,
              damage_reads,
              damage_logs,
              return_requests,
              invoice_items,
              invoices,
              stocktaking_counts,
              supplier_orders,
              suppliers,
              products,
              categories,
              currency_exchange_rates,
              bazaar_expenses,
              push_subscriptions,
              stored_files,
              users
            RESTART IDENTITY CASCADE`
          );
        } else {
          const sqliteTables = [
            'activity_notifications',
            'user_dismissed_alerts',
            'user_notification_cursors',
            'chat_reads',
            'chat_messages',
            'note_reads',
            'notes',
            'damage_reads',
            'damage_logs',
            'return_requests',
            'invoice_items',
            'invoices',
            'stocktaking_counts',
            'supplier_orders',
            'suppliers',
            'products',
            'categories',
            'currency_exchange_rates',
            'bazaar_expenses',
            'push_subscriptions',
            'stored_files',
            'users',
          ];
          for (const tbl of sqliteTables) {
            await tx.run(`DELETE FROM ${tbl}`);
          }
          try {
            await tx.run('DELETE FROM sqlite_sequence');
          } catch {
            // sqlite_sequence may not exist if no AUTOINCREMENT rows were inserted yet
          }
        }

        await tx.run(
          "DELETE FROM app_settings WHERE key IN ('system_name', 'system_logo_url', 'system_logo_192_url', 'system_logo_maskable_url', 'system_logo_badge_url', 'group_avatar_url', 'team_avatar_url', 'theme_primary_color', 'theme_accent_color', 'theme_bg_color', 'invoice_primary_color', 'invoice_accent_color')"
        );
        await tx.run('INSERT INTO categories (name, created_at) VALUES (?, ?) ON CONFLICT(name) DO NOTHING', ['عام', now]);
      });

      for (const dirPath of [getAvatarsDir(), getChatUploadsDir()]) {
        const baseDir = path.resolve(dirPath);
        if (fs.existsSync(baseDir)) {
          for (const entry of fs.readdirSync(baseDir)) {
            const fullPath = path.resolve(baseDir, entry);
            if (fullPath.startsWith(baseDir + path.sep)) {
              try {
                fs.rmSync(fullPath, { recursive: true, force: true });
              } catch {
                // ignore
              }
            }
          }
        }
      }

      for (const row of userRows) {
        realtimeHooks.disconnectUser?.(Number(row.id));
      }

      res.json({ reset: true, needsBootstrap: true });
    })
  );

  app.delete(
    '/api/chat/messages/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const messageId = Number(req.params.id);
      if (!Number.isFinite(messageId) || messageId <= 0) {
        res.status(400).json({ error: 'معرف الرسالة غير صالح' });
        return;
      }

      const existing = await dbGet<{ id: number; attachment_url: string | null }>(
        'SELECT id, attachment_url FROM chat_messages WHERE id = ?',
        [messageId]
      );
      if (!existing) {
        res.status(404).json({ error: 'الرسالة غير موجودة' });
        return;
      }

      await withTransaction(async (tx) => {
        await tx.run('UPDATE chat_messages SET reply_to_id = NULL WHERE reply_to_id = ?', [messageId]);
        await tx.run("DELETE FROM activity_notifications WHERE kind = 'CHAT' AND ref_id = ?", [messageId]);
        await tx.run('DELETE FROM chat_messages WHERE id = ?', [messageId]);
      });

      await removeChatAttachmentFile(existing.attachment_url);
      broadcastSync(['chat', 'alerts']);
      res.json({ deleted: true, id: messageId });
    })
  );

  app.delete(
    '/api/chat/threads',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const threadType = String(req.query.threadType || req.body?.threadType || '').trim();
      const userARaw = req.query.userA ?? req.body?.userA;
      const userBRaw = req.query.userB ?? req.body?.userB;
      const peerRaw = req.query.peerId ?? req.body?.peerId;

      if (threadType === 'group' || peerRaw === 'group') {
        const attachmentRows = await dbAll<{ id: number; attachment_url: string | null }>(
          'SELECT id, attachment_url FROM chat_messages WHERE receiver_id IS NULL'
        );
        await withTransaction(async (tx) => {
          await tx.run("DELETE FROM activity_notifications WHERE kind = 'CHAT' AND peer_id = 'group'");
          await tx.run("DELETE FROM chat_reads WHERE thread_key = 'group'");
          await tx.run('DELETE FROM chat_messages WHERE receiver_id IS NULL');
        });
        for (const r of attachmentRows) {
          await removeChatAttachmentFile(r.attachment_url);
        }
        broadcastSync(['chat', 'alerts']);
        res.json({ deleted: true, deletedCount: attachmentRows.length });
        return;
      }

      const userAId =
        userARaw !== undefined && userARaw !== ''
          ? Number(userARaw)
          : peerRaw !== undefined && peerRaw !== ''
            ? actor.id
            : NaN;
      const userBId =
        userBRaw !== undefined && userBRaw !== ''
          ? Number(userBRaw)
          : peerRaw !== undefined && peerRaw !== ''
            ? Number(peerRaw)
            : NaN;

      if (!Number.isFinite(userAId) || !Number.isFinite(userBId) || userAId <= 0 || userBId <= 0) {
        res.status(400).json({ error: 'يرجى تحديد المحادثة المطلوب حذفها' });
        return;
      }

      const msgRows = await dbAll<{ id: number; attachment_url: string | null }>(
        `SELECT id, attachment_url FROM chat_messages
         WHERE (sender_id = ? AND receiver_id = ?)
            OR (sender_id = ? AND receiver_id = ?)`,
        [userAId, userBId, userBId, userAId]
      );

      await withTransaction(async (tx) => {
        for (const m of msgRows) {
          await tx.run('UPDATE chat_messages SET reply_to_id = NULL WHERE reply_to_id = ?', [m.id]);
          await tx.run("DELETE FROM activity_notifications WHERE kind = 'CHAT' AND ref_id = ?", [m.id]);
        }
        await tx.run('DELETE FROM chat_reads WHERE user_id = ? AND thread_key = ?', [userAId, `peer:${userBId}`]);
        await tx.run('DELETE FROM chat_reads WHERE user_id = ? AND thread_key = ?', [userBId, `peer:${userAId}`]);
        await tx.run(
          `DELETE FROM chat_messages
           WHERE (sender_id = ? AND receiver_id = ?)
              OR (sender_id = ? AND receiver_id = ?)`,
          [userAId, userBId, userBId, userAId]
        );
      });

      for (const m of msgRows) {
        await removeChatAttachmentFile(m.attachment_url);
      }

      broadcastSync(['chat', 'alerts']);
      res.json({ deleted: true, deletedCount: msgRows.length });
    })
  );

  app.get(
    '/api/chat/attachments/:fileKey',
    asyncHandler(async (req: Request, res: Response) => {
      const authHeader = req.headers.authorization;
      const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
      const rawToken =
        authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : queryToken;

      if (!rawToken) {
        res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً' });
        return;
      }
      const payload = verifyToken(rawToken);
      if (!payload) {
        res.status(401).json({ error: 'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول' });
        return;
      }
      const actor = await getUserById(payload.userId);
      if (!actor || !actor.is_active) {
        res.status(401).json({ error: 'الحساب غير صالح أو معطّل' });
        return;
      }
      const actorPerms = parsePermissions(actor.custom_permissions);
      if (actor.role === 'SELLER' && !actorPerms.can_use_notes_chat) {
        res.status(403).json({ error: 'ليس لديك صلاحية الوصول لمرفقات الدردشة' });
        return;
      }

      const safeKey = path.basename(String(req.params.fileKey || ''));
      if (!safeKey || safeKey === '.' || safeKey === '..') {
        res.status(400).json({ error: 'معرف الملف غير صالح' });
        return;
      }

      const msgRow = await dbGet<{
        sender_id: number;
        receiver_id: number | null;
        attachment_name: string | null;
        attachment_type: string | null;
      }>(
        `SELECT sender_id, receiver_id, attachment_name, attachment_type
         FROM chat_messages
         WHERE attachment_url = ?
         LIMIT 1`,
        [`/api/chat/attachments/${safeKey}`]
      );

      if (!msgRow) {
        res.status(404).json({ error: 'المرفق غير موجود' });
        return;
      }

      const isAdminActor = actor.role === 'SUPER_ADMIN' || actor.role === 'ADMIN';
      const canAccess =
        isAdminActor ||
        msgRow.receiver_id === null ||
        msgRow.sender_id === actor.id ||
        msgRow.receiver_id === actor.id;
      if (!canAccess) {
        res.status(403).json({ error: 'غير مصرح لك بعرض هذا المرفق' });
        return;
      }

      const forceDownload = req.query.download === '1';
      const safeInlineTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']);
      const mime = msgRow.attachment_type || 'application/octet-stream';
      const allowInline = !forceDownload && safeInlineTypes.has(mime);
      const downloadName = msgRow.attachment_name || safeKey;

      const dbFile = await dbGet<{ data_base64: string }>(
        "SELECT data_base64 FROM stored_files WHERE file_key = ? AND scope = 'chat'",
        [safeKey]
      );

      if (dbFile) {
        const buf = Buffer.from(dbFile.data_base64, 'base64');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=86400');
        res.setHeader('Content-Type', allowInline ? mime : 'application/octet-stream');
        res.setHeader(
          'Content-Disposition',
          `${allowInline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(downloadName)}`
        );
        res.send(buf);
        return;
      }

      const baseDir = path.resolve(getChatUploadsDir());
      const filePath = path.resolve(baseDir, safeKey);
      if (!filePath.startsWith(baseDir + path.sep) || !fs.existsSync(filePath)) {
        res.status(404).json({ error: 'الملف غير متاح على الخادم' });
        return;
      }

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.setHeader('Content-Type', allowInline ? mime : 'application/octet-stream');
      res.setHeader(
        'Content-Disposition',
        `${allowInline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(downloadName)}`
      );
      res.sendFile(filePath);
    })
  );

  // ---------- Web Push Notifications ----------

  app.get(
    '/api/push/vapid-public-key',
    requireAuth,
    asyncHandler(async (_req: AuthedRequest, res: Response) => {
      const vapid = await ensureVapidKeys();
      res.json({ publicKey: vapid.publicKey });
    })
  );

  app.post(
    '/api/push/subscribe',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const endpoint = String(req.body?.endpoint ?? '').trim();
      const p256dh = String(req.body?.keys?.p256dh ?? '').trim();
      const authKey = String(req.body?.keys?.auth ?? '').trim();
      const userAgent = String(req.body?.userAgent ?? req.headers['user-agent'] ?? '').slice(0, 300);

      if (!endpoint || !p256dh || !authKey) {
        res.status(400).json({ error: 'بيانات اشتراك الإشعارات غير مكتملة' });
        return;
      }

      const now = new Date().toISOString();
      await dbRun(
        `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET
           user_id = excluded.user_id,
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           user_agent = excluded.user_agent,
           updated_at = excluded.updated_at`,
        [actor.id, endpoint, p256dh, authKey, userAgent, now, now]
      );

      res.status(201).json({ subscribed: true });
    })
  );

  app.post(
    '/api/push/unsubscribe',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const endpoint = String(req.body?.endpoint ?? '').trim();
      if (endpoint) {
        await dbRun('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', [endpoint, actor.id]);
      }
      res.json({ unsubscribed: true });
    })
  );

  // Allows a background Service Worker to rotate an expiring push endpoint in place without storing user tokens.
  app.post(
    '/api/push/rotate',
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const oldEndpoint = String(req.body?.oldEndpoint ?? '').trim();
      const endpoint = String(req.body?.endpoint ?? '').trim();
      const p256dh = String(req.body?.keys?.p256dh ?? '').trim();
      const authKey = String(req.body?.keys?.auth ?? '').trim();
      if (!oldEndpoint || !endpoint || !p256dh || !authKey) {
        res.status(400).json({ error: 'بيانات تحديث اشتراك الإشعارات غير مكتملة' });
        return;
      }
      const existing = await dbGet<{ id: number }>(
        'SELECT id FROM push_subscriptions WHERE endpoint = ?',
        [oldEndpoint]
      );
      if (!existing) {
        res.status(404).json({ rotated: false });
        return;
      }
      const now = new Date().toISOString();
      if (endpoint !== oldEndpoint) {
        await dbRun('DELETE FROM push_subscriptions WHERE endpoint = ? AND id != ?', [endpoint, existing.id]);
      }
      await dbRun(
        `UPDATE push_subscriptions
         SET endpoint = ?, p256dh = ?, auth = ?, updated_at = ?
         WHERE id = ?`,
        [endpoint, p256dh, authKey, now, existing.id]
      );
      res.json({ rotated: true });
    })
  );

  app.get(
    '/api/push/status',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const endpoint = typeof req.query.endpoint === 'string' ? req.query.endpoint.trim() : '';
      const row = await dbGet<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE user_id = ?',
        [actor.id]
      );
      let thisDeviceRegistered = false;
      if (endpoint) {
        const match = await dbGet<{ id: number }>(
          'SELECT id FROM push_subscriptions WHERE user_id = ? AND endpoint = ?',
          [actor.id, endpoint]
        );
        thisDeviceRegistered = Boolean(match);
      }
      res.json({ subscriptionsCount: Number(row?.cnt ?? 0), thisDeviceRegistered });
    })
  );

  app.post(
    '/api/push/test',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const rawDelay = Number(req.body?.delaySeconds ?? 0);
      const delaySec = Number.isFinite(rawDelay) ? Math.min(15, Math.max(0, Math.round(rawDelay))) : 0;
      if (delaySec > 0) {
        await new Promise((resolve) => setTimeout(resolve, delaySec * 1000));
      }
      const sys = await getSystemSettings();
      const now = new Date().toISOString();
      const testNotif: LiveNotification = {
        id: `test-push-${actor.id}-${Date.now()}`,
        kind: 'NOTE',
        title: `إشعار تجريبي — ${sys.system_name}`,
        message: `تم وصول إشعار النظام إلى هاتفك بنجاح لحساب ${actor.name}.`,
        created_at: now,
      };
      const result = await dispatchWebPush(testNotif, (m) => m.userId === actor.id);
      res.json(result);
    })
  );

  // ---------- Admin Product Categories Management ----------

  app.get(
    '/api/categories',
    requireAuth,
    asyncHandler(async (_req: AuthedRequest, res: Response) => {
      res.json({ categories: await listCategories() });
    })
  );

  app.post(
    '/api/categories',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const name = String(req.body?.name ?? '').trim();
      if (!name) {
        res.status(400).json({ error: 'يرجى كتابة اسم الفئة أولاً' });
        return;
      }
      const existing = await dbGet<{ id: number }>('SELECT id FROM categories WHERE LOWER(name) = LOWER(?)', [name]);
      if (existing) {
        res.status(409).json({ error: 'هذه الفئة مضافة بالفعل' });
        return;
      }

      const now = new Date().toISOString();
      const catId = await dbInsert('INSERT INTO categories (name, created_at) VALUES (?, ?)', [name, now]);
      broadcastSync(['categories']);
      res.status(201).json({
        id: catId,
        name,
        categories: await listCategories(),
      });
    })
  );

  app.delete(
    '/api/categories/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const catId = Number(req.params.id);
      const existing = await dbGet<{ id: number; name: string }>('SELECT id, name FROM categories WHERE id = ?', [
        catId,
      ]);
      if (!existing) {
        res.status(404).json({ error: 'الفئة غير موجودة' });
        return;
      }
      if (existing.name === 'عام') {
        res.status(400).json({ error: 'لا يمكن حذف الفئة الافتراضية (عام)' });
        return;
      }

      const now = new Date().toISOString();
      await withTransaction(async (tx) => {
        await tx.run('INSERT INTO categories (name, created_at) VALUES (?, ?) ON CONFLICT(name) DO NOTHING', [
          'عام',
          now,
        ]);
        await tx.run("UPDATE products SET category = 'عام', updated_at = ? WHERE category = ?", [
          now,
          existing.name,
        ]);
        await tx.run('DELETE FROM categories WHERE id = ?', [catId]);
      });

      broadcastSync(['categories', 'products', 'stocktaking']);
      res.json({ deleted: true, categories: await listCategories() });
    })
  );

  // ---------- Best Sellers Analytics ----------

  app.get(
    '/api/analytics/best-sellers',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const rawPeriod = String(req.query.period ?? 'all').trim();
      const allowedPeriods: BestSellersPeriod[] = ['today', 'week', 'month', 'year', 'all'];
      const period: BestSellersPeriod = allowedPeriods.includes(rawPeriod as BestSellersPeriod)
        ? (rawPeriod as BestSellersPeriod)
        : 'all';
      const category = String(req.query.category ?? 'ALL').trim() || 'ALL';
      const search = String(req.query.search ?? '').trim();
      res.json(await buildBestSellersReport(period, category, search));
    })
  );

  // ---------- Suppliers & Merchants Management ----------

  app.get(
    '/api/suppliers',
    requireAuth,
    requireAdmin,
    asyncHandler(async (_req: AuthedRequest, res: Response) => {
      res.json(await buildSuppliersDashboardData());
    })
  );

  app.post(
    '/api/suppliers',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const name = String(req.body?.name ?? '').trim();
      const phone = String(req.body?.phone ?? '').trim() || null;
      const specialty = String(req.body?.specialty ?? '').trim() || null;
      const address = String(req.body?.address ?? '').trim() || null;
      const notes = String(req.body?.notes ?? '').trim() || null;

      if (!name) {
        res.status(400).json({ error: 'يرجى إدخال اسم المورد أو التاجر' });
        return;
      }

      const now = new Date().toISOString();
      const supplierId = await dbInsert(
        'INSERT INTO suppliers (name, phone, specialty, address, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [name, phone, specialty, address, notes, now]
      );

      broadcastSync(['suppliers']);
      res.status(201).json({ id: supplierId, ...(await buildSuppliersDashboardData()) });
    })
  );

  app.patch(
    '/api/suppliers/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const supplierId = Number(req.params.id);
      const existing = await dbGet<{
        id: number;
        name: string;
        phone: string | null;
        specialty: string | null;
        address: string | null;
        notes: string | null;
      }>('SELECT * FROM suppliers WHERE id = ?', [supplierId]);
      if (!existing) {
        res.status(404).json({ error: 'المورد غير موجود' });
        return;
      }

      const name = req.body?.name !== undefined ? String(req.body.name).trim() : existing.name;
      const phone = req.body?.phone !== undefined ? String(req.body.phone ?? '').trim() || null : existing.phone;
      const specialty =
        req.body?.specialty !== undefined ? String(req.body.specialty ?? '').trim() || null : existing.specialty;
      const address =
        req.body?.address !== undefined ? String(req.body.address ?? '').trim() || null : existing.address;
      const notes = req.body?.notes !== undefined ? String(req.body.notes ?? '').trim() || null : existing.notes;

      if (!name) {
        res.status(400).json({ error: 'اسم المورد مطلوب' });
        return;
      }

      await dbRun('UPDATE suppliers SET name = ?, phone = ?, specialty = ?, address = ?, notes = ? WHERE id = ?', [
        name,
        phone,
        specialty,
        address,
        notes,
        supplierId,
      ]);

      broadcastSync(['suppliers']);
      res.json(await buildSuppliersDashboardData());
    })
  );

  app.delete(
    '/api/suppliers/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const supplierId = Number(req.params.id);
      const existing = await dbGet('SELECT id FROM suppliers WHERE id = ?', [supplierId]);
      if (!existing) {
        res.status(404).json({ error: 'المورد غير موجود' });
        return;
      }

      await dbRun('DELETE FROM suppliers WHERE id = ?', [supplierId]);
      broadcastSync(['suppliers']);
      res.json({ deleted: true, ...(await buildSuppliersDashboardData()) });
    })
  );

  app.post(
    '/api/supplier-orders',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const actor = req.authUser!;
      const supplierId = Number(req.body?.supplier_id);
      const productIdRaw = req.body?.product_id;
      const productId =
        productIdRaw !== undefined && productIdRaw !== null && productIdRaw !== '' ? Number(productIdRaw) : null;
      let itemName = String(req.body?.item_name ?? '').trim();
      let category = String(req.body?.category ?? 'عام').trim() || 'عام';
      const quantity = Math.floor(Number(req.body?.quantity ?? 0));
      const unitCostEgp = Number(req.body?.unit_cost_egp ?? 0);
      const paidEgp = Number(req.body?.paid_egp ?? 0);
      const status = req.body?.status === 'RECEIVED' ? 'RECEIVED' : 'ORDERED';
      const orderDate = String(req.body?.order_date ?? '').trim() || new Date().toISOString().slice(0, 10);
      const expectedDate = String(req.body?.expected_date ?? '').trim() || null;
      const notes = String(req.body?.notes ?? '').trim() || null;
      const restockProduct = Boolean(req.body?.restock_product);

      const supplierRow = await dbGet('SELECT id FROM suppliers WHERE id = ?', [supplierId]);
      if (!supplierRow) {
        res.status(404).json({ error: 'يرجى اختيار المورد أولاً' });
        return;
      }

      if (productId !== null) {
        const prod = await dbGet<{ id: number; name: string; category: string }>(
          "SELECT id, name, COALESCE(NULLIF(TRIM(category), ''), 'عام') AS category FROM products WHERE id = ?",
          [productId]
        );
        if (!prod) {
          res.status(404).json({ error: 'الصنف المختار غير موجود بالمخزون' });
          return;
        }
        if (!itemName) itemName = prod.name;
        if (!req.body?.category) category = prod.category;
      }

      if (
        !itemName ||
        Number.isNaN(quantity) ||
        quantity <= 0 ||
        Number.isNaN(unitCostEgp) ||
        unitCostEgp < 0 ||
        Number.isNaN(paidEgp) ||
        paidEgp < 0
      ) {
        res.status(400).json({ error: 'يرجى مراجعة بيانات البضاعة والكمية والتكلفة' });
        return;
      }

      const totalCostEgp = Number((quantity * unitCostEgp).toFixed(2));
      const cleanPaidEgp = Number(Math.min(paidEgp, totalCostEgp).toFixed(2));
      const now = new Date().toISOString();
      const receivedAt = status === 'RECEIVED' ? now : null;

      const orderId = await withTransaction(async (tx) => {
        const id = await tx.insert(
          `INSERT INTO supplier_orders (supplier_id, product_id, item_name, category, quantity, unit_cost_egp, total_cost_egp, paid_egp, status, order_date, expected_date, received_at, notes, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            supplierId,
            productId,
            itemName,
            category,
            quantity,
            unitCostEgp,
            totalCostEgp,
            cleanPaidEgp,
            status,
            orderDate,
            expectedDate,
            receivedAt,
            notes,
            actor.id,
            now,
          ]
        );

        if (status === 'RECEIVED' && restockProduct && productId !== null) {
          if (unitCostEgp > 0) {
            await tx.run(
              'UPDATE products SET stock_quantity = stock_quantity + ?, wholesale_price = ?, updated_at = ? WHERE id = ?',
              [quantity, unitCostEgp, now, productId]
            );
          } else {
            await tx.run('UPDATE products SET stock_quantity = stock_quantity + ?, updated_at = ? WHERE id = ?', [
              quantity,
              now,
              productId,
            ]);
          }
        }
        return id;
      });

      const syncScopes =
        status === 'RECEIVED' && restockProduct && productId !== null
          ? ['suppliers', 'products', 'stocktaking', 'dashboard', 'reports']
          : ['suppliers', 'reports'];
      broadcastSync(syncScopes);
      res.status(201).json({ id: orderId, ...(await buildSuppliersDashboardData()) });
    })
  );

  app.patch(
    '/api/supplier-orders/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const orderId = Number(req.params.id);
      const existing = await dbGet<{
        id: number;
        product_id: number | null;
        quantity: number;
        unit_cost_egp: number;
        total_cost_egp: number;
        paid_egp: number;
        status: 'ORDERED' | 'RECEIVED';
        received_at: string | null;
        notes: string | null;
      }>('SELECT * FROM supplier_orders WHERE id = ?', [orderId]);
      if (!existing) {
        res.status(404).json({ error: 'سجل البضاعة غير موجود' });
        return;
      }

      const nextStatus =
        req.body?.status === 'RECEIVED' || req.body?.status === 'ORDERED' ? req.body.status : existing.status;

      let nextPaidRaw = Number(existing.paid_egp);
      if (req.body?.pay_additional_egp !== undefined && req.body?.pay_additional_egp !== '') {
        const addAmt = Number(req.body.pay_additional_egp);
        if (Number.isNaN(addAmt) || addAmt < 0) {
          res.status(400).json({ error: 'المبلغ المسدد غير صالح' });
          return;
        }
        nextPaidRaw = Number(existing.paid_egp) + addAmt;
      } else if (req.body?.paid_egp !== undefined) {
        nextPaidRaw = Number(req.body.paid_egp);
        if (Number.isNaN(nextPaidRaw) || nextPaidRaw < 0) {
          res.status(400).json({ error: 'المبلغ المدفوع غير صالح' });
          return;
        }
      }

      const nextPaidEgp = Number(Math.min(nextPaidRaw, Number(existing.total_cost_egp)).toFixed(2));
      const nextNotes =
        req.body?.notes !== undefined ? String(req.body.notes ?? '').trim() || null : existing.notes;
      const restockProduct = Boolean(req.body?.restock_product);

      const now = new Date().toISOString();
      const nextReceivedAt = nextStatus === 'RECEIVED' ? existing.received_at ?? now : null;
      const didTransitionToReceived = existing.status !== 'RECEIVED' && nextStatus === 'RECEIVED';

      await withTransaction(async (tx) => {
        await tx.run('UPDATE supplier_orders SET status = ?, paid_egp = ?, notes = ?, received_at = ? WHERE id = ?', [
          nextStatus,
          nextPaidEgp,
          nextNotes,
          nextReceivedAt,
          orderId,
        ]);

        if (didTransitionToReceived && restockProduct && existing.product_id !== null) {
          if (Number(existing.unit_cost_egp) > 0) {
            await tx.run(
              'UPDATE products SET stock_quantity = stock_quantity + ?, wholesale_price = ?, updated_at = ? WHERE id = ?',
              [existing.quantity, existing.unit_cost_egp, now, existing.product_id]
            );
          } else {
            await tx.run('UPDATE products SET stock_quantity = stock_quantity + ?, updated_at = ? WHERE id = ?', [
              existing.quantity,
              now,
              existing.product_id,
            ]);
          }
        }
      });

      const syncScopes =
        didTransitionToReceived && restockProduct && existing.product_id !== null
          ? ['suppliers', 'products', 'stocktaking', 'dashboard', 'reports']
          : ['suppliers', 'reports'];
      broadcastSync(syncScopes);
      res.json(await buildSuppliersDashboardData());
    })
  );

  app.delete(
    '/api/supplier-orders/:id',
    requireAuth,
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const orderId = Number(req.params.id);
      const existing = await dbGet('SELECT id FROM supplier_orders WHERE id = ?', [orderId]);
      if (!existing) {
        res.status(404).json({ error: 'السجل غير موجود' });
        return;
      }
      await dbRun('DELETE FROM supplier_orders WHERE id = ?', [orderId]);
      broadcastSync(['suppliers', 'reports']);
      res.json({ deleted: true, ...(await buildSuppliersDashboardData()) });
    })
  );

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'نقطة النهاية غير موجودة' });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('API Error:', err);
    res.status(500).json({ error: 'حدث خطأ داخلي في الخادم، يرجى المحاولة مرة أخرى' });
  });

  return app;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

export async function renderBrandedIndexHtml(rawHtml: string): Promise<string> {
  let sys: SystemSettings = {
    system_name: DEFAULT_SYSTEM_NAME,
    system_logo_url: null,
    system_logo_badge_url: null,
    group_avatar_url: null,
    team_avatar_url: null,
    ...DEFAULT_THEME_COLORS,
  };
  try {
    if (getDbStatus().persistent) {
      await ensureDbReady();
      sys = await getSystemSettings();
    }
  } catch {
    return rawHtml;
  }

  const resolvedName = sys.system_name?.trim() || DEFAULT_SYSTEM_NAME;
  const isNeutral = resolvedName === DEFAULT_SYSTEM_NAME;
  const fullTitle = isNeutral ? 'نظام إدارة المبيعات والمخزون' : `${resolvedName} — نظام إدارة المبيعات والمخزون`;
  const appleTitle = isNeutral ? 'إدارة المبيعات' : resolvedName;
  const fullDesc = isNeutral
    ? 'تطبيق ويب متجاوب لإدارة المبيعات والمخزون في الوقت الفعلي بعملات مستقلة وصلاحيات هرمية.'
    : `تطبيق ويب متجاوب لإدارة مبيعات ومخزون ${resolvedName} في الوقت الفعلي بعملات مستقلة وصلاحيات هرمية.`;
  const themeColor = sys.theme_primary_color || DEFAULT_THEME_COLORS.theme_primary_color;

  let html = rawHtml;
  html = html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapeHtmlAttr(fullTitle)}</title>`);
  html = html.replace(
    /<meta\s+name="apple-mobile-web-app-title"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta name="apple-mobile-web-app-title" content="${escapeHtmlAttr(appleTitle)}" />`
  );
  html = html.replace(
    /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta name="description" content="${escapeHtmlAttr(fullDesc)}" />`
  );
  html = html.replace(
    /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta property="og:title" content="${escapeHtmlAttr(fullTitle)}" />`
  );
  html = html.replace(
    /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta property="og:description" content="${escapeHtmlAttr(fullDesc)}" />`
  );
  html = html.replace(
    /<meta\s+name="theme-color"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta name="theme-color" content="${escapeHtmlAttr(themeColor)}" />`
  );

  if (sys.system_logo_url) {
    const safeLogo = escapeHtmlAttr(sys.system_logo_url);
    html = html.replace(
      /<link\s+rel="icon"[^>]*\/?>/i,
      () => `<link rel="icon" href="${safeLogo}" />`
    );
    html = html.replace(
      /<link\s+rel="apple-touch-icon"[^>]*\/?>/i,
      () => `<link rel="apple-touch-icon" href="${safeLogo}" />`
    );
  }

  const injectedScript = `<script>window.__SERVER_SYSTEM_SETTINGS__=${safeJsonForInlineScript(sys)};</script>`;
  html = html.replace('</head>', () => `    ${injectedScript}\n  </head>`);
  return html;
}
