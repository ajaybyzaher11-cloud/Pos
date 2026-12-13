import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import multer from 'multer';
import * as webpush from 'web-push';
import { WebSocketServer, WebSocket } from 'ws';
import {
  AVATARS_DIR,
  CHAT_UPLOADS_DIR,
  db,
  generateProductBarcode,
  generateProductSku,
  getNextInvoiceNumber,
  getNextProductSku,
  parsePermissions,
} from './server/db.ts';
import { hashPassword, signToken, verifyPassword, verifyToken } from './server/auth.ts';
import {
  buildActiveAlertsForUser,
  buildBestSellersReport,
  buildDailyCommissionReport,
  buildDashboardData,
  buildStocktakingData,
  buildSuperAdminProfitSummary,
  buildSuppliersDashboardData,
  clearActivityAlertsForUser,
  getUnreadChatSummary,
  getUnseenDamageCount,
  getUserById,
  insertActivityNotification,
  listBazaarExpenses,
  listCategories,
  listChatMessages,
  listDamageLogs,
  listExchangeRates,
  listInvoices,
  listNotesForUser,
  listProducts,
  listReturnRequests,
  toPublicUser,
} from './server/queries.ts';
import type { BestSellersPeriod, LiveNotification, SellerPermissions, UserRole } from './src/types.ts';

interface AuthedRequest extends Request {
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

interface WsClientMeta {
  userId: number;
  role: UserRole;
}

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use((req: Request, res: Response, next: NextFunction) => {
  if (process.env.NODE_ENV !== 'production' || req.path.startsWith('/api') || req.path === '/' || req.path.endsWith('.html')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const wsClients = new Map<WebSocket, WsClientMeta>();

wss.on('connection', (socket) => {
  socket.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as { type?: string; token?: string };
      if (msg.type === 'auth' && typeof msg.token === 'string') {
        const payload = verifyToken(msg.token);
        if (!payload) {
          socket.close(4001, 'Unauthorized');
          return;
        }
        const user = getUserById(payload.userId);
        if (!user || !user.is_active) {
          socket.close(4001, 'Inactive');
          return;
        }
        wsClients.set(socket, { userId: user.id, role: user.role });
        socket.send(JSON.stringify({ type: 'auth:ok' }));
      }
    } catch {
      // ignore malformed messages
    }
  });

  socket.on('close', () => {
    wsClients.delete(socket);
  });
});

function broadcastSync(scopes: string[], roles?: UserRole[], targetUserIds?: number[]) {
  const payload = JSON.stringify({ type: 'sync', scopes });
  for (const [client, meta] of wsClients.entries()) {
    if (client.readyState !== WebSocket.OPEN) continue;
    if (roles && !roles.includes(meta.role)) continue;
    if (targetUserIds && !targetUserIds.includes(meta.userId)) continue;
    client.send(payload);
  }
}

function getOrCreateVapidKeys(): { publicKey: string; privateKey: string } {
  const pubRow = db.prepare("SELECT value FROM app_settings WHERE key = 'vapid_public_key'").get() as
    | { value: string }
    | undefined;
  const privRow = db.prepare("SELECT value FROM app_settings WHERE key = 'vapid_private_key'").get() as
    | { value: string }
    | undefined;
  if (pubRow?.value && privRow?.value) {
    return { publicKey: pubRow.value, privateKey: privRow.value };
  }
  const generated = webpush.generateVAPIDKeys();
  const now = new Date().toISOString();
  const upsert = db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  );
  upsert.run('vapid_public_key', generated.publicKey, now);
  upsert.run('vapid_private_key', generated.privateKey, now);
  return generated;
}

const vapidKeys = getOrCreateVapidKeys();
webpush.setVapidDetails('mailto:admin@cleopatra-bazaar.local', vapidKeys.publicKey, vapidKeys.privateKey);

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
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, CHAT_UPLOADS_DIR),
    filename: (_req, file, cb) => {
      const cleanOrig = decodeOriginalFilename(file.originalname || '');
      const ext = path
        .extname(cleanOrig)
        .replace(/[^a-zA-Z0-9.]/g, '')
        .slice(0, 12)
        .toLowerCase();
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB
  },
});

const ALLOWED_AVATAR_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, AVATARS_DIR),
    filename: (_req, file, cb) => {
      const extMap: Record<string, string> = {
        'image/jpeg': '.jpg',
        'image/png': '.png',
        'image/webp': '.webp',
        'image/gif': '.gif',
      };
      const ext = extMap[file.mimetype] || '.jpg';
      cb(null, `${crypto.randomUUID()}${ext}`);
    },
  }),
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

function removeAvatarFile(avatarUrl: string | null | undefined) {
  if (!avatarUrl || !avatarUrl.startsWith('/api/avatars/')) return;
  const safeKey = path.basename(avatarUrl);
  if (!safeKey) return;
  const fullPath = path.join(AVATARS_DIR, safeKey);
  if (fs.existsSync(fullPath)) {
    try {
      fs.unlinkSync(fullPath);
    } catch {
      // ignore
    }
  }
}

function getAppSetting(key: string): string | null {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value?: string } | undefined;
  return row?.value ?? null;
}

function setAppSetting(key: string, value: string | null): void {
  if (!value) {
    db.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
    return;
  }
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value, now);
}

function getChatAvatarSettings(): { group_avatar_url: string | null; team_avatar_url: string | null } {
  return {
    group_avatar_url: getAppSetting('group_avatar_url'),
    team_avatar_url: getAppSetting('team_avatar_url'),
  };
}

async function dispatchWebPush(
  notification: LiveNotification,
  filterFn: (meta: WsClientMeta) => boolean
): Promise<{ sent: number; total: number }> {
  const subs = db
    .prepare(
      `SELECT ps.id, ps.user_id, ps.endpoint, ps.p256dh, ps.auth, u.role
       FROM push_subscriptions ps
       JOIN users u ON u.id = ps.user_id
       WHERE u.is_active = 1`
    )
    .all() as Array<{
    id: number;
    user_id: number;
    endpoint: string;
    p256dh: string;
    auth: string;
    role: UserRole;
  }>;

  const matching = subs.filter((s) => filterFn({ userId: s.user_id, role: s.role }));
  if (matching.length === 0) return { sent: 0, total: 0 };

  const payloadStr = JSON.stringify(notification);
  let sent = 0;

  await Promise.allSettled(
    matching.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payloadStr,
          { TTL: 86400 }
        );
        sent += 1;
      } catch (err: unknown) {
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? Number((err as { statusCode?: number }).statusCode)
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
        }
      }
    })
  );

  return { sent, total: matching.length };
}

function sendNotification(
  notification: LiveNotification,
  filterFn: (meta: WsClientMeta) => boolean
) {
  const payload = JSON.stringify({ type: 'notification', notification });
  for (const [client, meta] of wsClients.entries()) {
    if (client.readyState !== WebSocket.OPEN) continue;
    if (filterFn(meta)) {
      client.send(payload);
    }
  }
  void dispatchWebPush(notification, filterFn);
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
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
  const user = getUserById(payload.userId);
  if (!user) {
    res.status(401).json({ error: 'تم حذف هذا الحساب، يرجى تسجيل الدخول بحساب صالح' });
    return;
  }
  if (!user.is_active) {
    res.status(403).json({ error: 'الحساب معطّل من قِبل الإدارة' });
    return;
  }
  req.authUser = {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
    custom_permissions: parsePermissions(user.custom_permissions),
    commission_rate: Number(user.commission_rate ?? 0),
    is_active: Boolean(user.is_active),
  };
  next();
}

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
  // Strictly strip any numeric digits from currency name per SRS Currency/Price rule
  return raw.replace(/[0-9٠-٩]/g, '').trim();
}

function resolveCurrency(currencyChoice: string, customCurrencyName?: string): { name: string; symbol: string } | null {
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

// ---------- Auth & Bootstrap Routes ----------

app.get('/api/auth/bootstrap-status', (_req: Request, res: Response) => {
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
  res.json({ needsBootstrap: (row?.cnt ?? 0) === 0 });
});

app.post('/api/auth/bootstrap', (req: Request, res: Response) => {
  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
  if ((countRow?.cnt ?? 0) > 0) {
    res.status(403).json({ error: 'تم إعداد حساب الأدمن الأساسي مسبقاً' });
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

  const info = db
    .prepare(
      `INSERT INTO users (name, username, password_hash, role, custom_permissions, commission_rate, fixed_salary, is_active, created_at)
       VALUES (?, ?, ?, 'SUPER_ADMIN', ?, 0, 0, 1, ?)`
    )
    .run(name, username, passwordHash, perms, now);

  const user = getUserById(Number(info.lastInsertRowid))!;
  const token = signToken(user.id, user.role);
  res.status(201).json({ token, user: toPublicUser(user) });
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  const username = String(req.body?.username ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  if (!username || !password) {
    res.status(400).json({ error: 'يرجى إدخال اسم المستخدم وكلمة المرور' });
    return;
  }
  const row = db
    .prepare('SELECT * FROM users WHERE LOWER(username) = ?')
    .get(username) as Parameters<typeof toPublicUser>[0] | undefined;

  if (!row || !verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
    return;
  }
  if (!row.is_active) {
    res.status(403).json({ error: 'تم تعطيل هذا الحساب من قِبل الإدارة' });
    return;
  }
  const token = signToken(row.id, row.role);
  res.json({ token, user: toPublicUser(row) });
});

app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
  const user = getUserById(req.authUser!.id);
  if (!user) {
    res.status(404).json({ error: 'المستخدم غير موجود' });
    return;
  }
  res.json({ user: toPublicUser(user) });
});

app.get('/api/alerts', requireAuth, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const alerts = buildActiveAlertsForUser(actor.role, actor.id, actor.custom_permissions);
  const chat_unread = getUnreadChatSummary(actor.id);
  const unseen_damage_count = getUnseenDamageCount(actor.id, actor.role);
  res.json({ alerts, chat_unread, unseen_damage_count });
});

app.post('/api/alerts/clear', requireAuth, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const clearedId = clearActivityAlertsForUser(actor.id);
  broadcastSync(['alerts'], undefined, [actor.id]);
  res.json({ cleared: true, last_cleared_id: clearedId });
});

// ---------- Users & Roles Management ----------

app.get('/api/users', requireAuth, (req: AuthedRequest, res: Response) => {
  const role = req.authUser!.role;
  // Sellers/Staff only need basic active user list for Notes/Chat contacts
  if (role === 'SELLER') {
    const contacts = db
      .prepare('SELECT id, name, username, role, job_title, avatar_url, is_active, created_at FROM users WHERE is_active = 1 ORDER BY id ASC')
      .all();
    res.json({ users: contacts });
    return;
  }
  const rows = db.prepare('SELECT * FROM users ORDER BY id ASC').all() as unknown as Array<
    Parameters<typeof toPublicUser>[0]
  >;
  res.json({ users: rows.map(toPublicUser) });
});

app.post('/api/users', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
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

  const existing = db.prepare('SELECT id FROM users WHERE LOWER(username) = ?').get(username);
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
  const info = db
    .prepare(
      `INSERT INTO users (name, username, password_hash, role, job_title, custom_permissions, commission_rate, fixed_salary, has_salary, has_commission, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    )
    .run(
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
      now
    );

  const created = getUserById(Number(info.lastInsertRowid))!;
  broadcastSync(['users', 'reports']);
  res.status(201).json({ user: toPublicUser(created) });
});

app.patch('/api/users/:id', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const targetId = Number(req.params.id);
  const target = getUserById(targetId);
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
      ? (String(req.body.job_title ?? '').trim().slice(0, 60) || null)
      : (target.job_title ?? null);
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

  db.prepare(
    `UPDATE users SET name = ?, role = ?, job_title = ?, custom_permissions = ?, commission_rate = ?, fixed_salary = ?, has_salary = ?, has_commission = ?, is_active = ?, password_hash = ? WHERE id = ?`
  ).run(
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
    targetId
  );

  const updated = getUserById(targetId)!;
  broadcastSync(['users', 'reports']);
  res.json({ user: toPublicUser(updated) });
});

app.delete('/api/users/:id', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const targetId = Number(req.params.id);
  const target = getUserById(targetId);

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

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE invoices SET seller_id = NULL WHERE seller_id = ?').run(targetId);
    db.prepare('UPDATE return_requests SET requested_by = NULL WHERE requested_by = ?').run(targetId);
    db.prepare('UPDATE return_requests SET approved_by = NULL WHERE approved_by = ?').run(targetId);
    db.prepare('UPDATE damage_logs SET reported_by = NULL WHERE reported_by = ?').run(targetId);
    db.prepare('UPDATE notes SET author_id = NULL WHERE author_id = ?').run(targetId);
    db.prepare('UPDATE notes SET target_user_id = NULL WHERE target_user_id = ?').run(targetId);
    db.prepare('UPDATE stocktaking_counts SET updated_by = NULL WHERE updated_by = ?').run(targetId);
    db.prepare('UPDATE currency_exchange_rates SET updated_by = NULL WHERE updated_by = ?').run(targetId);
    db.prepare('UPDATE bazaar_expenses SET created_by = NULL WHERE created_by = ?').run(targetId);
    db.prepare('DELETE FROM chat_messages WHERE sender_id = ? OR receiver_id = ?').run(targetId, targetId);
    db.prepare('DELETE FROM note_reads WHERE user_id = ?').run(targetId);
    db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // Disconnect any active WebSocket session for the deleted user
  for (const [client, meta] of wsClients.entries()) {
    if (meta.userId === targetId) {
      client.close(4001, 'Account deleted');
      wsClients.delete(client);
    }
  }

  removeAvatarFile(target.avatar_url);
  broadcastSync(['users', 'notes', 'chat']);
  res.json({ deleted: true });
});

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
  (req: AuthedRequest, res: Response) => {
    const actor = req.authUser!;
    if (!req.file) {
      res.status(400).json({ error: 'يرجى اختيار صورة للحساب أولاً' });
      return;
    }
    const existing = getUserById(actor.id);
    if (!existing) {
      if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      res.status(404).json({ error: 'الحساب غير موجود' });
      return;
    }

    const nextAvatarUrl = `/api/avatars/${req.file.filename}`;
    db.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').run(nextAvatarUrl, actor.id);
    removeAvatarFile(existing.avatar_url);

    const updated = getUserById(actor.id)!;
    broadcastSync(['users', 'notes', 'chat']);
    res.json({ user: toPublicUser(updated) });
  }
);

app.delete('/api/users/me/avatar', requireAuth, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const existing = getUserById(actor.id);
  if (!existing) {
    res.status(404).json({ error: 'الحساب غير موجود' });
    return;
  }
  removeAvatarFile(existing.avatar_url);
  db.prepare('UPDATE users SET avatar_url = NULL WHERE id = ?').run(actor.id);
  const updated = getUserById(actor.id)!;
  broadcastSync(['users', 'notes', 'chat']);
  res.json({ user: toPublicUser(updated) });
});

app.get('/api/avatars/:fileKey', (req: Request, res: Response) => {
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
  const actor = getUserById(payload.userId);
  if (!actor || !actor.is_active) {
    res.status(401).json({ error: 'الحساب غير صالح أو معطّل' });
    return;
  }

  const safeKey = path.basename(String(req.params.fileKey || ''));
  if (!safeKey || safeKey === '.' || safeKey === '..') {
    res.status(400).json({ error: 'معرف الصورة غير صالح' });
    return;
  }

  const filePath = path.join(AVATARS_DIR, safeKey);
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: 'صورة الحساب غير موجودة' });
    return;
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(filePath);
});

// ---------- Products & Inventory (Hard Delete + Snapshot Preservation) ----------

app.get('/api/products', requireAuth, (req: AuthedRequest, res: Response) => {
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
  const products = listProducts(actor.role, actor.custom_permissions.can_view_stock);
  res.json({
    products,
    next_invoice_number: getNextInvoiceNumber(),
    next_product_sku: getNextProductSku(),
  });
});

app.post('/api/products', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const name = String(req.body?.name ?? '').trim();
  const category = String(req.body?.category ?? 'عام').trim() || 'عام';
  const stockQty = Number(req.body?.stock_quantity ?? 0);
  const lowStockAlert = Number(req.body?.low_stock_alert ?? 5);
  const wholesalePrice = Number(req.body?.wholesale_price ?? 0);
  const minSellingPrice = Number(req.body?.min_selling_price ?? 0);

  if (!name || Number.isNaN(stockQty) || stockQty < 0 || Number.isNaN(lowStockAlert) || lowStockAlert < 0) {
    res.status(400).json({ error: 'بيانات الصنف أو الكمية غير صالحة' });
    return;
  }
  if (Number.isNaN(wholesalePrice) || wholesalePrice < 0 || Number.isNaN(minSellingPrice) || minSellingPrice < 0) {
    res.status(400).json({ error: 'سعر الجملة والحد الأدنى للبيع يجب أن يكونا أرقاماً صالحة' });
    return;
  }

  const now = new Date().toISOString();
  let productId = 0;

  // Mandatory immutable auto-generated SKU & Barcode: never allow manual override even at creation
  db.exec('BEGIN');
  try {
    db.prepare('INSERT OR IGNORE INTO categories (name, created_at) VALUES (?, ?)').run(category, now);
    const info = db
      .prepare(
        `INSERT INTO products (name, sku, barcode, category, stock_quantity, low_stock_alert, wholesale_price, min_selling_price, created_at, updated_at)
         VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(name, category, Math.floor(stockQty), Math.floor(lowStockAlert), wholesalePrice, minSellingPrice, now, now);

    productId = Number(info.lastInsertRowid);
    const autoSku = generateProductSku(productId);
    const autoBarcode = generateProductBarcode(productId);
    db.prepare('UPDATE products SET sku = ?, barcode = ? WHERE id = ?').run(autoSku, autoBarcode, productId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (Math.floor(stockQty) <= Math.floor(lowStockAlert)) {
    sendNotification(
      {
        id: `active-low-${productId}`,
        kind: 'LOW_STOCK',
        title: 'تنبيه انخفاض المخزون',
        message: `الصنف "${name}" رصيده الحالي (${Math.floor(stockQty)}) وصل إلى الحد الأدنى للتنبيه (${Math.floor(lowStockAlert)})`,
        created_at: now,
        ref_id: productId,
      },
      (m) => m.role === 'SUPER_ADMIN' || m.role === 'ADMIN'
    );
  }

  broadcastSync(['products', 'categories', 'stocktaking', 'dashboard']);
  const created = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  res.status(201).json({ product: created });
});

app.patch('/api/products/:id', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const productId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(productId) as
    | {
        id: number;
        name: string;
        sku: string | null;
        barcode: string | null;
        category: string | null;
        stock_quantity: number;
        low_stock_alert: number;
        wholesale_price: number;
        min_selling_price: number;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'الصنف غير موجود' });
    return;
  }

  const name = req.body?.name !== undefined ? String(req.body.name).trim() : existing.name;
  const category =
    req.body?.category !== undefined
      ? String(req.body.category ?? '').trim() || 'عام'
      : (existing.category && existing.category.trim() ? existing.category : 'عام');
  // Immutable SKU & Barcode: never allow modifying product codes after creation
  const sku = existing.sku && existing.sku.trim() ? existing.sku : generateProductSku(productId);
  const barcode = existing.barcode && existing.barcode.trim() ? existing.barcode : generateProductBarcode(productId);
  const stockQty =
    req.body?.stock_quantity !== undefined ? Math.floor(Number(req.body.stock_quantity)) : existing.stock_quantity;
  const lowStockAlert =
    req.body?.low_stock_alert !== undefined ? Math.floor(Number(req.body.low_stock_alert)) : existing.low_stock_alert;
  const wholesalePrice =
    req.body?.wholesale_price !== undefined ? Number(req.body.wholesale_price) : existing.wholesale_price;
  const minSellingPrice =
    req.body?.min_selling_price !== undefined ? Number(req.body.min_selling_price) : existing.min_selling_price;

  if (!name || stockQty < 0 || lowStockAlert < 0 || wholesalePrice < 0 || minSellingPrice < 0) {
    res.status(400).json({ error: 'القيم المدخلة غير صالحة' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare('INSERT OR IGNORE INTO categories (name, created_at) VALUES (?, ?)').run(category, now);
  db.prepare(
    `UPDATE products SET name = ?, sku = ?, barcode = ?, category = ?, stock_quantity = ?, low_stock_alert = ?, wholesale_price = ?, min_selling_price = ?, updated_at = ? WHERE id = ?`
  ).run(name, sku, barcode, category, stockQty, lowStockAlert, wholesalePrice, minSellingPrice, now, productId);

  if (stockQty <= lowStockAlert) {
    sendNotification(
      {
        id: `active-low-${productId}`,
        kind: 'LOW_STOCK',
        title: 'تنبيه انخفاض المخزون',
        message: `الصنف "${name}" رصيده الحالي (${stockQty}) وصل إلى الحد الأدنى (${lowStockAlert})`,
        created_at: now,
        ref_id: productId,
      },
      (m) => m.role === 'SUPER_ADMIN' || m.role === 'ADMIN'
    );
  }

  broadcastSync(['products', 'categories', 'stocktaking', 'dashboard']);
  const updated = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  res.json({ product: updated });
});

app.delete('/api/products/:id', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const productId = Number(req.params.id);
  const existing = db.prepare('SELECT id FROM products WHERE id = ?').get(productId);
  if (!existing) {
    res.status(404).json({ error: 'الصنف غير موجود' });
    return;
  }
  // Hard Delete from DB: invoice_items and damage_logs retain snapshot fields with product_id = NULL
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE invoice_items SET product_id = NULL WHERE product_id = ?').run(productId);
    db.prepare('UPDATE damage_logs SET product_id = NULL WHERE product_id = ?').run(productId);
    db.prepare('DELETE FROM stocktaking_counts WHERE product_id = ?').run(productId);
    db.prepare('DELETE FROM products WHERE id = ?').run(productId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  broadcastSync(['products', 'stocktaking', 'dashboard']);
  res.json({ deleted: true });
});

// ---------- POS Sales & Invoices ----------

app.get('/api/invoices', requireAuth, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const filterSellerId = req.query.sellerId ? Number(req.query.sellerId) : undefined;
  const invoices = listInvoices(actor.role, actor.id, filterSellerId);
  res.json({ invoices });
});

app.post('/api/invoices', requireAuth, (req: AuthedRequest, res: Response) => {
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

  const validatedItems: ValidatedCartItem[] = [];
  const requestedQtyByProduct = new Map<number, number>();

  for (const raw of rawItems) {
    const productId = Number(raw?.product_id);
    const quantity = Math.floor(Number(raw?.quantity ?? 0));
    const unitSellPrice = Number(raw?.unit_sell_price ?? 0);

    if (!productId || quantity <= 0 || Number.isNaN(unitSellPrice) || unitSellPrice <= 0) {
      res.status(400).json({ error: 'بيانات أحد الأصناف في السلة غير مكتملة أو غير صالحة' });
      return;
    }

    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId) as
      | {
          id: number;
          name: string;
          stock_quantity: number;
          low_stock_alert: number;
          wholesale_price: number;
          min_selling_price: number;
        }
      | undefined;

    if (!product) {
      res.status(404).json({ error: 'أحد الأصناف المختارة غير موجود في المخزون' });
      return;
    }

    const prevRequested = requestedQtyByProduct.get(productId) ?? 0;
    const totalRequested = prevRequested + quantity;
    if (totalRequested > product.stock_quantity) {
      res.status(400).json({
        error: `الكمية المطلوبة من "${product.name}" (${totalRequested}) تتجاوز المتاح بالمخزون (${product.stock_quantity})`,
      });
      return;
    }
    requestedQtyByProduct.set(productId, totalRequested);

    // Prevent selling below Min Selling Price when selling in EGP (wholesale & min_selling_price are always in EGP)
    if (currency.name === 'جنيه مصري' && unitSellPrice < product.min_selling_price) {
      res.status(400).json({
        error: `مرفوض البيع بالخسارة: السعر المدخل لصنف "${product.name}" (${unitSellPrice} ج.م) أقل من الحد الأدنى للبيع (${product.min_selling_price} ج.م)`,
      });
      return;
    }

    validatedItems.push({
      productId: product.id,
      productName: product.name,
      quantity,
      unitSellPrice,
      unitWholesalePrice: product.wholesale_price,
      newStock: product.stock_quantity - totalRequested,
      lowStockAlert: product.low_stock_alert,
    });
  }

  const now = new Date().toISOString();
  const invoiceNumber = getNextInvoiceNumber();

  db.exec('BEGIN');
  try {
    const invInfo = db
      .prepare(
        `INSERT INTO invoices (invoice_number, seller_id, seller_name_snapshot, currency_name, currency_symbol, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(invoiceNumber, actor.id, actor.name, currency.name, currency.symbol, now);
    const invoiceId = Number(invInfo.lastInsertRowid);

    const insertItemStmt = db.prepare(
      `INSERT INTO invoice_items (invoice_id, product_id, product_name_snapshot, quantity, unit_sell_price, unit_wholesale_price_snapshot, currency_name, currency_symbol, returned_quantity)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`
    );
    const updateStockStmt = db.prepare('UPDATE products SET stock_quantity = stock_quantity - ?, updated_at = ? WHERE id = ?');

    for (const item of validatedItems) {
      insertItemStmt.run(
        invoiceId,
        item.productId,
        item.productName,
        item.quantity,
        item.unitSellPrice,
        item.unitWholesalePrice,
        currency.name,
        currency.symbol
      );
      updateStockStmt.run(item.quantity, now, item.productId);
    }
    db.exec('COMMIT');

    // Emit low stock alerts to Admins ONLY
    for (const item of validatedItems) {
      if (item.newStock <= item.lowStockAlert) {
        sendNotification(
          {
            id: `active-low-${item.productId}`,
            kind: 'LOW_STOCK',
            title: 'تنبيه انخفاض المخزون',
            message: `الصنف "${item.productName}" وصل رصيده إلى ${item.newStock} قطعة (حد التنبيه: ${item.lowStockAlert})`,
            created_at: now,
            ref_id: item.productId,
          },
          (m) => m.role === 'SUPER_ADMIN' || m.role === 'ADMIN'
        );
      }
    }

    const saleSummary = validatedItems.map((i) => `${i.productName} (${i.quantity})`).join('، ');
    const saleTotal = Number(
      validatedItems.reduce((sum, i) => sum + i.quantity * i.unitSellPrice, 0).toFixed(2)
    );
    const saleNotif = insertActivityNotification({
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
    sendNotification(saleNotif, (m) => m.userId !== actor.id);

    broadcastSync(['invoices', 'products', 'dashboard', 'stocktaking', 'reports', 'alerts']);
    const createdInvoice = listInvoices(actor.role, actor.id).find((inv) => inv.id === invoiceId) ?? null;
    res.status(201).json({ invoice_id: invoiceId, invoice_number: invoiceNumber, invoice: createdInvoice });
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
});

// ---------- Item-Level Return Workflow ----------

app.get('/api/returns', requireAuth, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  if (actor.role === 'SELLER' && !actor.custom_permissions.can_request_return) {
    res.status(403).json({ error: 'ليس لديك صلاحية الاطلاع على طلبات الاسترجاع' });
    return;
  }
  const returns = listReturnRequests(actor.role, actor.id);
  res.json({ returns });
});

app.post('/api/returns', requireAuth, (req: AuthedRequest, res: Response) => {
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

  const item = db
    .prepare(
      `SELECT ii.*, inv.invoice_number, inv.seller_id
       FROM invoice_items ii
       JOIN invoices inv ON inv.id = ii.invoice_id
       WHERE ii.id = ?`
    )
    .get(invoiceItemId) as
    | {
        id: number;
        invoice_id: number;
        invoice_number: number;
        seller_id: number;
        product_name_snapshot: string;
        quantity: number;
        returned_quantity: number;
      }
    | undefined;

  if (!item) {
    res.status(404).json({ error: 'بند الفاتورة غير موجود' });
    return;
  }

  if (actor.role === 'SELLER' && item.seller_id !== actor.id) {
    res.status(403).json({ error: 'لا يمكنك طلب استرجاع لفاتورة بائع آخر' });
    return;
  }

  const activeReservedRow = db
    .prepare(
      `SELECT COALESCE(SUM(return_quantity), 0) AS reserved
       FROM return_requests
       WHERE invoice_item_id = ? AND status IN ('PENDING', 'APPROVED')`
    )
    .get(invoiceItemId) as { reserved: number };

  const availableToReturn = item.quantity - item.returned_quantity - (activeReservedRow?.reserved ?? 0);
  if (returnQuantity > availableToReturn) {
    res.status(400).json({ error: `الكمية المتاحة للاسترجاع من هذا البند هي (${availableToReturn}) فقط` });
    return;
  }

  const now = new Date().toISOString();
  const initialStatus = 'PENDING';

  const info = db
    .prepare(
      `INSERT INTO return_requests (invoice_id, invoice_item_id, requested_by, approved_by, return_quantity, return_reason, status, created_at, approved_at)
       VALUES (?, ?, ?, NULL, ?, ?, 'PENDING', ?, NULL)`
    )
    .run(item.invoice_id, item.id, actor.id, returnQuantity, returnReason, now);

  const retReqNotif = insertActivityNotification({
    kind: 'RETURN_REQUEST',
    title: 'طلب استرجاع جديد بانتظار الموافقة',
    message: `بواسطة ${actor.name}: فاتورة #${item.invoice_number} — ${item.product_name_snapshot} (${returnQuantity} قطعة) — السبب: ${returnReason}`,
    actorId: actor.id,
    targetRole: 'ALL',
    refId: Number(info.lastInsertRowid),
    createdAt: now,
  });
  sendNotification(retReqNotif, (m) => m.userId !== actor.id);

  broadcastSync(['returns', 'dashboard', 'alerts']);
  res.status(201).json({ id: Number(info.lastInsertRowid), status: initialStatus });
});

app.post('/api/returns/:id/approve', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const reqId = Number(req.params.id);
  const rr = db
    .prepare(
      `SELECT rr.*, inv.invoice_number, ii.product_name_snapshot
       FROM return_requests rr
       JOIN invoices inv ON inv.id = rr.invoice_id
       JOIN invoice_items ii ON ii.id = rr.invoice_item_id
       WHERE rr.id = ?`
    )
    .get(reqId) as
    | {
        id: number;
        requested_by: number;
        status: string;
        invoice_number: number;
        product_name_snapshot: string;
        return_quantity: number;
      }
    | undefined;

  if (!rr) {
    res.status(404).json({ error: 'طلب الاسترجاع غير موجود' });
    return;
  }
  if (rr.status !== 'PENDING') {
    res.status(400).json({ error: 'تم البت في هذا الطلب مسبقاً' });
    return;
  }

  const now = new Date().toISOString();
  // IMPORTANT: Stock & Accounting do NOT change on Approve; only when Seller confirms physical receipt!
  db.prepare(`UPDATE return_requests SET status = 'APPROVED', approved_by = ?, approved_at = ? WHERE id = ?`).run(
    actor.id,
    now,
    reqId
  );

  const retAppNotif = insertActivityNotification({
    kind: 'RETURN_APPROVED',
    title: 'تمت الموافقة على طلب الاسترجاع',
    message: `تمت موافقة الإدارة على استرجاع ${rr.product_name_snapshot} (فاتورة #${rr.invoice_number}). يرجى تأكيد إتمام الاسترجاع عند استلام القطعة من العميل.`,
    actorId: actor.id,
    targetRole: 'ALL',
    refId: reqId,
    createdAt: now,
  });
  sendNotification(retAppNotif, (m) => m.userId !== actor.id);

  broadcastSync(['returns', 'dashboard', 'alerts']);
  res.json({ status: 'APPROVED' });
});

app.post('/api/returns/:id/reject', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const reqId = Number(req.params.id);
  const rr = db
    .prepare(
      `SELECT rr.id, rr.requested_by, rr.status, rr.return_quantity, inv.invoice_number, ii.product_name_snapshot
       FROM return_requests rr
       JOIN invoices inv ON inv.id = rr.invoice_id
       JOIN invoice_items ii ON ii.id = rr.invoice_item_id
       WHERE rr.id = ?`
    )
    .get(reqId) as
    | {
        id: number;
        requested_by: number;
        status: string;
        return_quantity: number;
        invoice_number: number;
        product_name_snapshot: string;
      }
    | undefined;
  if (!rr) {
    res.status(404).json({ error: 'طلب الاسترجاع غير موجود' });
    return;
  }
  if (rr.status !== 'PENDING') {
    res.status(400).json({ error: 'تم البت في هذا الطلب مسبقاً' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(`UPDATE return_requests SET status = 'REJECTED', approved_by = ?, approved_at = ? WHERE id = ?`).run(
    actor.id,
    now,
    reqId
  );

  const retRejNotif = insertActivityNotification({
    kind: 'RETURN_REJECTED',
    title: 'تم رفض طلب الاسترجاع',
    message: `رفضت الإدارة طلب استرجاع ${rr.product_name_snapshot} (${rr.return_quantity} قطعة) — فاتورة #${rr.invoice_number}.`,
    actorId: actor.id,
    targetRole: 'ALL',
    refId: reqId,
    createdAt: now,
  });
  sendNotification(retRejNotif, (m) => m.userId !== actor.id);

  broadcastSync(['returns', 'dashboard', 'alerts']);
  res.json({ status: 'REJECTED' });
});

app.post('/api/returns/:id/confirm', requireAuth, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  if (actor.role === 'SELLER' && !actor.custom_permissions.can_request_return) {
    res.status(403).json({ error: 'ليس لديك صلاحية تأكيد استلام المرتجعات' });
    return;
  }
  const reqId = Number(req.params.id);

  const rr = db
    .prepare(
      `SELECT rr.*, inv.invoice_number, inv.seller_id, ii.product_id, ii.product_name_snapshot, ii.quantity, ii.returned_quantity
       FROM return_requests rr
       JOIN invoices inv ON inv.id = rr.invoice_id
       JOIN invoice_items ii ON ii.id = rr.invoice_item_id
       WHERE rr.id = ?`
    )
    .get(reqId) as
    | {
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
      }
    | undefined;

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
  if (rr.returned_quantity + rr.return_quantity > rr.quantity) {
    res.status(400).json({ error: 'تتجاوز كمية الاسترجاع كمية الصنف المباعة في الفاتورة' });
    return;
  }

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare(`UPDATE return_requests SET status = 'COMPLETED', completed_at = ? WHERE id = ?`).run(now, reqId);
    db.prepare('UPDATE invoice_items SET returned_quantity = returned_quantity + ? WHERE id = ?').run(
      rr.return_quantity,
      rr.invoice_item_id
    );
    if (rr.product_id !== null) {
      db.prepare('UPDATE products SET stock_quantity = stock_quantity + ?, updated_at = ? WHERE id = ?').run(
        rr.return_quantity,
        now,
        rr.product_id
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const retDoneNotif = insertActivityNotification({
    kind: 'RETURN_COMPLETED',
    title: 'تم تأكيد استلام المرتجع وتحديث المخزون',
    message: `تم استلام ${rr.return_quantity} قطعة من "${rr.product_name_snapshot}" (فاتورة #${rr.invoice_number}) وإعادتها للمخزون.`,
    actorId: actor.id,
    targetRole: 'ALL',
    refId: reqId,
    createdAt: now,
  });
  sendNotification(retDoneNotif, (m) => m.userId !== actor.id);

  broadcastSync(['returns', 'invoices', 'products', 'dashboard', 'stocktaking', 'reports', 'alerts']);
  res.json({ status: 'COMPLETED' });
});

// ---------- Damage System (Wholesale Price Deducted from Net Profit ONLY) ----------

app.get('/api/damage-logs', requireAuth, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  if (actor.role === 'SELLER' && !actor.custom_permissions.can_report_damage) {
    res.status(403).json({ error: 'ليس لديك صلاحية الاطلاع على سجل الهالك' });
    return;
  }
  const logs = listDamageLogs(actor.role);
  res.json({ damage_logs: logs });
});

app.post('/api/damage-logs', requireAuth, (req: AuthedRequest, res: Response) => {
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

  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId) as
    | {
        id: number;
        name: string;
        stock_quantity: number;
        low_stock_alert: number;
        wholesale_price: number;
      }
    | undefined;

  if (!product) {
    res.status(404).json({ error: 'الصنف غير موجود' });
    return;
  }
  if (quantity > product.stock_quantity) {
    res.status(400).json({ error: `الكمية المسجلة كهالك (${quantity}) أكبر من المتاح بالمخزون (${product.stock_quantity})` });
    return;
  }

  const now = new Date().toISOString();
  const newStock = product.stock_quantity - quantity;

  let damageLogId = 0;
  db.exec('BEGIN');
  try {
    const dmgInfo = db
      .prepare(
        `INSERT INTO damage_logs (product_id, product_name_snapshot, reported_by, quantity, unit_wholesale_price_snapshot, currency_name, reason, created_at)
         VALUES (?, ?, ?, ?, ?, 'جنيه مصري', ?, ?)`
      )
      .run(product.id, product.name, actor.id, quantity, product.wholesale_price, reason, now);
    damageLogId = Number(dmgInfo.lastInsertRowid);

    db.prepare('UPDATE products SET stock_quantity = ?, updated_at = ? WHERE id = ?').run(newStock, now, product.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (newStock <= product.low_stock_alert) {
    sendNotification(
      {
        id: `active-low-${product.id}`,
        kind: 'LOW_STOCK',
        title: 'تنبيه انخفاض المخزون',
        message: `الصنف "${product.name}" رصيده الحالي (${newStock}) وصل للحد الأدنى للتنبيه`,
        created_at: now,
        ref_id: product.id,
      },
      (m) => m.role === 'SUPER_ADMIN' || m.role === 'ADMIN'
    );
  }

  const dmgNotif = insertActivityNotification({
    kind: 'DAMAGE',
    title: 'تم تسجيل قطعة تالفة / هالكة',
    message: `سجّل ${actor.name} هالك (${quantity} قطعة) من "${product.name}" — السبب: ${reason}`,
    actorId: actor.id,
    targetRole: 'ALL',
    refId: damageLogId,
    createdAt: now,
  });
  sendNotification(dmgNotif, (m) => m.userId !== actor.id);

  broadcastSync(['damage', 'products', 'dashboard', 'stocktaking', 'alerts']);
  res.status(201).json({ recorded: true, id: damageLogId });
});

app.post('/api/damage-logs/mark-seen', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const maxRow = db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM damage_logs').get() as { max_id: number };
  const maxId = Number(maxRow?.max_id ?? 0);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO damage_reads (user_id, last_seen_damage_id, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET last_seen_damage_id = MAX(damage_reads.last_seen_damage_id, excluded.last_seen_damage_id), updated_at = excluded.updated_at`
  ).run(actor.id, maxId, now);

  broadcastSync(['alerts'], undefined, [actor.id]);
  res.json({ ok: true, last_seen_damage_id: maxId });
});

// ---------- Admin Dashboard, Stocktaking & Daily Commission Report (Strictly Admin/Super Admin) ----------

app.get('/api/dashboard', requireAuth, requireAdmin, (_req: AuthedRequest, res: Response) => {
  res.json(buildDashboardData());
});

app.get('/api/stocktaking', requireAuth, requireAdmin, (_req: AuthedRequest, res: Response) => {
  res.json({ rows: buildStocktakingData() });
});

app.put('/api/stocktaking/:productId', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const productId = Number(req.params.productId);
  const actualCount = Math.floor(Number(req.body?.actual_count));

  if (!productId || Number.isNaN(actualCount) || actualCount < 0) {
    res.status(400).json({ error: 'يرجى إدخال العدد الفعلي الصحيح على الرف' });
    return;
  }
  const product = db.prepare('SELECT id FROM products WHERE id = ?').get(productId);
  if (!product) {
    res.status(404).json({ error: 'الصنف غير موجود' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO stocktaking_counts (product_id, actual_count, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(product_id) DO UPDATE SET actual_count = excluded.actual_count, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
  ).run(productId, actualCount, actor.id, now);

  broadcastSync(['stocktaking'], ['SUPER_ADMIN', 'ADMIN']);
  res.json({ saved: true });
});

app.get('/api/reports/commissions', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const dateParam = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : undefined;
  const fromParam = typeof req.query.fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.fromDate) ? req.query.fromDate : undefined;
  const toParam = typeof req.query.toDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.toDate) ? req.query.toDate : undefined;
  const monthParam = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : undefined;
  const yearParam = typeof req.query.year === 'string' && /^\d{4}$/.test(req.query.year) ? req.query.year : undefined;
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
    buildDailyCommissionReport({
      period: periodParam ?? 'today',
      date: dateParam ?? new Date().toISOString().slice(0, 10),
      fromDate: fromParam,
      toDate: toParam,
      month: monthParam,
      year: yearParam,
      sellerId: sellerId && !Number.isNaN(sellerId) ? sellerId : undefined,
    })
  );
});

// ---------- Super Admin ONLY: Currency Exchange Rates & EGP Profit Cycle ----------

app.get('/api/exchange-rates', requireAuth, requireSuperAdmin, (_req: AuthedRequest, res: Response) => {
  res.json({ rates: listExchangeRates() });
});

app.put('/api/exchange-rates', requireAuth, requireSuperAdmin, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const items: Array<{ currency_name?: unknown; rate_to_egp?: unknown }> = Array.isArray(req.body?.rates)
    ? req.body.rates
    : [{ currency_name: req.body?.currency_name, rate_to_egp: req.body?.rate_to_egp }];

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    const upsertStmt = db.prepare(
      `INSERT INTO currency_exchange_rates (currency_name, rate_to_egp, updated_by, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(currency_name) DO UPDATE SET rate_to_egp = excluded.rate_to_egp, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
    );
    const deleteStmt = db.prepare('DELETE FROM currency_exchange_rates WHERE currency_name = ?');

    for (const item of items) {
      const cname = sanitizeCurrencyName(String(item?.currency_name ?? ''));
      if (!cname || cname === 'جنيه مصري') continue;
      const rateRaw = item?.rate_to_egp;
      if (rateRaw === '' || rateRaw === null || rateRaw === undefined || Number(rateRaw) <= 0) {
        deleteStmt.run(cname);
        continue;
      }
      const rateNum = Number(rateRaw);
      if (!Number.isFinite(rateNum) || rateNum <= 0) {
        db.exec('ROLLBACK');
        res.status(400).json({ error: `سعر الصرف المدخل لعملة "${cname}" غير صالح` });
        return;
      }
      upsertStmt.run(cname, rateNum, actor.id, now);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  broadcastSync(['exchange_rates', 'stocktaking', 'reports'], ['SUPER_ADMIN']);
  res.json({ rates: listExchangeRates() });
});

app.get('/api/super-admin/profit-summary', requireAuth, requireSuperAdmin, (req: AuthedRequest, res: Response) => {
  const dateParam = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : undefined;
  const fromParam = typeof req.query.fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.fromDate) ? req.query.fromDate : undefined;
  const toParam = typeof req.query.toDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.toDate) ? req.query.toDate : undefined;
  const monthParam = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : undefined;
  const yearParam = typeof req.query.year === 'string' && /^\d{4}$/.test(req.query.year) ? req.query.year : undefined;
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
    buildSuperAdminProfitSummary({
      date: dateParam,
      fromDate: fromParam,
      toDate: toParam,
      month: monthParam,
      year: yearParam,
      period: periodParam ?? 'today',
      sellerId: sellerId && !Number.isNaN(sellerId) ? sellerId : undefined,
    })
  );
});

app.get('/api/super-admin/expenses', requireAuth, requireSuperAdmin, (req: AuthedRequest, res: Response) => {
  const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : undefined;
  const fromDate = typeof req.query.fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.fromDate) ? req.query.fromDate : undefined;
  const toDate = typeof req.query.toDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.toDate) ? req.query.toDate : undefined;
  const month = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : undefined;
  const year = typeof req.query.year === 'string' && /^\d{4}$/.test(req.query.year) ? req.query.year : undefined;
  res.json({ expenses: listBazaarExpenses({ date, fromDate, toDate, month, year }) });
});

app.post('/api/super-admin/expenses', requireAuth, requireSuperAdmin, (req: AuthedRequest, res: Response) => {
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
  const insertedIds: number[] = [];

  db.exec('BEGIN');
  try {
    const stmt = db.prepare(
      `INSERT INTO bazaar_expenses (group_title, title, category, amount_egp, expense_date, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const v of validated) {
      const info = stmt.run(groupTitle, v.title, v.category, v.amountEgp, expenseDateRaw, v.notes, actor.id, now);
      insertedIds.push(Number(info.lastInsertRowid));
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  broadcastSync(['expenses', 'stocktaking', 'reports'], ['SUPER_ADMIN']);
  const placeholders = insertedIds.map(() => '?').join(',');
  const createdRows = db
    .prepare(`SELECT * FROM bazaar_expenses WHERE id IN (${placeholders}) ORDER BY id ASC`)
    .all(...insertedIds);
  res.status(201).json({ expenses: createdRows, expense: createdRows[0] });
});

app.delete('/api/super-admin/expenses/:id', requireAuth, requireSuperAdmin, (req: AuthedRequest, res: Response) => {
  const expenseId = Number(req.params.id);
  const existing = db.prepare('SELECT id FROM bazaar_expenses WHERE id = ?').get(expenseId);
  if (!existing) {
    res.status(404).json({ error: 'المصروف غير موجود' });
    return;
  }
  db.prepare('DELETE FROM bazaar_expenses WHERE id = ?').run(expenseId);
  broadcastSync(['expenses', 'stocktaking', 'reports'], ['SUPER_ADMIN']);
  res.json({ deleted: true });
});

// ---------- Operational Notes & Live Chat (Separate Tables per SRS 3.5 & 4) ----------

app.get('/api/notes', requireAuth, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  if (actor.role === 'SELLER' && !actor.custom_permissions.can_use_notes_chat) {
    res.status(403).json({ error: 'ليس لديك صلاحية الملاحظات والمحادثة الفورية' });
    return;
  }
  res.json({ notes: listNotesForUser(actor.role, actor.id) });
});

app.post('/api/notes', requireAuth, (req: AuthedRequest, res: Response) => {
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
    if (req.body?.target_user_id !== null && req.body?.target_user_id !== undefined && req.body?.target_user_id !== '') {
      targetUserId = Number(req.body.target_user_id);
      const targetUser = getUserById(targetUserId);
      if (!targetUser) {
        res.status(404).json({ error: 'البائع المحدد غير موجود' });
        return;
      }
    }
  }

  const now = new Date().toISOString();
  const info = db
    .prepare('INSERT INTO notes (author_id, target_user_id, content, is_read, created_at) VALUES (?, ?, ?, 0, ?)')
    .run(actor.id, targetUserId, content, now);

  const noteId = Number(info.lastInsertRowid);
  if (actor.role === 'SELLER') {
    const noteNotif = insertActivityNotification({
      kind: 'NOTE',
      title: `ملاحظة تشغيلية من ${actor.name}`,
      message: content,
      actorId: actor.id,
      targetRole: 'ADMIN',
      refId: noteId,
      createdAt: now,
    });
    sendNotification(noteNotif, (m) => m.role === 'SUPER_ADMIN' || m.role === 'ADMIN');
  } else {
    const noteNotif = insertActivityNotification({
      kind: 'NOTE',
      title: `توجيه من الإدارة (${actor.name})`,
      message: content,
      actorId: actor.id,
      targetRole: targetUserId !== null ? 'USER' : 'ALL',
      targetUserId,
      refId: noteId,
      createdAt: now,
    });
    sendNotification(
      noteNotif,
      (m) => (targetUserId !== null ? m.userId === targetUserId : m.userId !== actor.id)
    );
  }

  broadcastSync(['notes', 'alerts']);
  res.status(201).json({ id: noteId });
});

app.post('/api/notes/:id/read', requireAuth, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const noteId = Number(req.params.id);
  const note = db.prepare('SELECT id FROM notes WHERE id = ?').get(noteId);
  if (!note) {
    res.status(404).json({ error: 'الملاحظة غير موجودة' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO note_reads (note_id, user_id, read_at) VALUES (?, ?, ?) ON CONFLICT(note_id, user_id) DO NOTHING'
  ).run(noteId, actor.id, now);
  db.prepare('UPDATE notes SET is_read = 1 WHERE id = ?').run(noteId);

  broadcastSync(['notes', 'alerts']);
  res.json({ is_read: true });
});

app.get('/api/chat', requireAuth, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  if (actor.role === 'SELLER' && !actor.custom_permissions.can_use_notes_chat) {
    res.status(403).json({ error: 'ليس لديك صلاحية المحادثة الفورية' });
    return;
  }
  const peerRaw = req.query.peerId;
  const peerId = peerRaw !== undefined && peerRaw !== '' && peerRaw !== 'group' ? Number(peerRaw) : null;
  const now = new Date().toISOString();
  let updatedUnread = false;

  if (peerId !== null && !Number.isNaN(peerId)) {
    const info = db
      .prepare('UPDATE chat_messages SET is_read = 1 WHERE sender_id = ? AND receiver_id = ? AND is_read = 0')
      .run(peerId, actor.id);
    if (Number(info.changes ?? 0) > 0) updatedUnread = true;

    const maxPeerRow = db
      .prepare(
        `SELECT COALESCE(MAX(id), 0) AS max_id FROM chat_messages
         WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)`
      )
      .get(actor.id, peerId, peerId, actor.id) as { max_id: number };
    db.prepare(
      `INSERT INTO chat_reads (user_id, thread_key, last_read_id, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, thread_key) DO UPDATE SET last_read_id = MAX(chat_reads.last_read_id, excluded.last_read_id), updated_at = excluded.updated_at`
    ).run(actor.id, `peer:${peerId}`, Number(maxPeerRow?.max_id ?? 0), now);
  } else {
    const maxGroupRow = db
      .prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM chat_messages WHERE receiver_id IS NULL')
      .get() as { max_id: number };
    const maxGroupId = Number(maxGroupRow?.max_id ?? 0);
    const prevReadRow = db
      .prepare("SELECT last_read_id FROM chat_reads WHERE user_id = ? AND thread_key = 'group'")
      .get(actor.id) as { last_read_id: number } | undefined;
    if (maxGroupId > Number(prevReadRow?.last_read_id ?? 0)) {
      updatedUnread = true;
    }
    db.prepare(
      `INSERT INTO chat_reads (user_id, thread_key, last_read_id, updated_at)
       VALUES (?, 'group', ?, ?)
       ON CONFLICT(user_id, thread_key) DO UPDATE SET last_read_id = MAX(chat_reads.last_read_id, excluded.last_read_id), updated_at = excluded.updated_at`
    ).run(actor.id, maxGroupId, now);
  }

  if (updatedUnread) {
    broadcastSync(['alerts'], undefined, [actor.id]);
  }
  res.json({ messages: listChatMessages(actor.id, peerId) });
});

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
  (req: AuthedRequest, res: Response) => {
    const actor = req.authUser!;
    if (actor.role === 'SELLER' && !actor.custom_permissions.can_use_notes_chat) {
      if (req.file?.path && fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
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

    if (receiverId !== null && (Number.isNaN(receiverId) || !getUserById(receiverId))) {
      if (uploadedFile?.path && fs.existsSync(uploadedFile.path)) fs.unlinkSync(uploadedFile.path);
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
        const parentMsg = db
          .prepare('SELECT id, sender_id, receiver_id FROM chat_messages WHERE id = ?')
          .get(replyToId) as { id: number; sender_id: number; receiver_id: number | null } | undefined;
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

    const attachmentName = uploadedFile ? decodeOriginalFilename(uploadedFile.originalname || 'attachment') : null;
    const attachmentType = uploadedFile ? uploadedFile.mimetype || 'application/octet-stream' : null;
    const attachmentUrl = uploadedFile ? `/api/chat/attachments/${uploadedFile.filename}` : null;
    const attachmentSize = uploadedFile ? Number(uploadedFile.size ?? 0) : null;

    const now = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO chat_messages (sender_id, receiver_id, message, reply_to_id, attachment_name, attachment_type, attachment_url, attachment_size, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(
        actor.id,
        receiverId,
        message,
        replyToId,
        attachmentName,
        attachmentType,
        attachmentUrl,
        attachmentSize,
        now
      );
    const chatId = Number(info.lastInsertRowid);

    // Mark sender's own read cursor up to this message
    const threadKey = receiverId === null ? 'group' : `peer:${receiverId}`;
    db.prepare(
      `INSERT INTO chat_reads (user_id, thread_key, last_read_id, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, thread_key) DO UPDATE SET last_read_id = MAX(chat_reads.last_read_id, excluded.last_read_id), updated_at = excluded.updated_at`
    ).run(actor.id, threadKey, chatId, now);

    const notifPreview = message
      ? attachmentName
        ? `${attachmentType?.startsWith('image/') ? '📷' : '📎'} ${message}`
        : message
      : attachmentType?.startsWith('image/')
        ? '📷 أرسل صورة جديدة'
        : `📎 أرسل ملفاً: ${attachmentName ?? 'مرفق'}`;

    sendNotification(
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
  }
);

app.get('/api/chat/settings', requireAuth, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  if (actor.role === 'SELLER' && !actor.custom_permissions.can_use_notes_chat) {
    res.status(403).json({ error: 'ليس لديك صلاحية المحادثة الفورية' });
    return;
  }
  res.json(getChatAvatarSettings());
});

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
  (req: AuthedRequest, res: Response) => {
    const rawKind = String(req.query.kind || req.body?.kind || '').trim();
    if (rawKind !== 'group' && rawKind !== 'team') {
      if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      res.status(400).json({ error: 'نوع الصورة غير صالح' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'يرجى اختيار صورة أولاً' });
      return;
    }

    const settingKey = rawKind === 'group' ? 'group_avatar_url' : 'team_avatar_url';
    const oldUrl = getAppSetting(settingKey);
    const nextUrl = `/api/avatars/${req.file.filename}`;
    setAppSetting(settingKey, nextUrl);
    removeAvatarFile(oldUrl);

    broadcastSync(['chat_settings', 'chat']);
    res.json(getChatAvatarSettings());
  }
);

app.delete('/api/chat/settings/avatar', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const rawKind = String(req.query.kind || req.body?.kind || '').trim();
  if (rawKind !== 'group' && rawKind !== 'team') {
    res.status(400).json({ error: 'نوع الصورة غير صالح' });
    return;
  }

  const settingKey = rawKind === 'group' ? 'group_avatar_url' : 'team_avatar_url';
  const oldUrl = getAppSetting(settingKey);
  removeAvatarFile(oldUrl);
  setAppSetting(settingKey, null);

  broadcastSync(['chat_settings', 'chat']);
  res.json(getChatAvatarSettings());
});

app.get('/api/chat/attachments/:fileKey', (req: Request, res: Response) => {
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
  const actor = getUserById(payload.userId);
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

  const msgRow = db
    .prepare(
      `SELECT sender_id, receiver_id, attachment_name, attachment_type
       FROM chat_messages
       WHERE attachment_url = ?
       LIMIT 1`
    )
    .get(`/api/chat/attachments/${safeKey}`) as
    | {
        sender_id: number;
        receiver_id: number | null;
        attachment_name: string | null;
        attachment_type: string | null;
      }
    | undefined;

  if (!msgRow) {
    res.status(404).json({ error: 'المرفق غير موجود' });
    return;
  }

  const canAccess =
    msgRow.receiver_id === null || msgRow.sender_id === actor.id || msgRow.receiver_id === actor.id;
  if (!canAccess) {
    res.status(403).json({ error: 'غير مصرح لك بعرض هذا المرفق' });
    return;
  }

  const filePath = path.join(CHAT_UPLOADS_DIR, safeKey);
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: 'الملف غير متاح على الخادم' });
    return;
  }

  const forceDownload = req.query.download === '1';
  const safeInlineTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf']);
  const mime = msgRow.attachment_type || 'application/octet-stream';
  const allowInline = !forceDownload && safeInlineTypes.has(mime);
  const downloadName = msgRow.attachment_name || safeKey;

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('Content-Type', allowInline ? mime : 'application/octet-stream');
  res.setHeader(
    'Content-Disposition',
    `${allowInline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(downloadName)}`
  );
  res.sendFile(filePath);
});

// ---------- Web Push Notifications (Phone & Desktop OS Alerts) ----------

app.get('/api/push/vapid-public-key', requireAuth, (_req: AuthedRequest, res: Response) => {
  res.json({ publicKey: vapidKeys.publicKey });
});

app.post('/api/push/subscribe', requireAuth, (req: AuthedRequest, res: Response) => {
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
  db.prepare(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       user_id = excluded.user_id,
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       user_agent = excluded.user_agent,
       updated_at = excluded.updated_at`
  ).run(actor.id, endpoint, p256dh, authKey, userAgent, now, now);

  res.status(201).json({ subscribed: true });
});

app.post('/api/push/unsubscribe', requireAuth, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const endpoint = String(req.body?.endpoint ?? '').trim();
  if (endpoint) {
    db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(endpoint, actor.id);
  }
  res.json({ unsubscribed: true });
});

app.post('/api/push/test', requireAuth, async (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const now = new Date().toISOString();
  const testNotif: LiveNotification = {
    id: `test-push-${actor.id}-${Date.now()}`,
    kind: 'NOTE',
    title: 'إشعار تجريبي — بازار كليوباترا',
    message: `تم ربط إشعارات الهاتف والجهاز بنجاح لحساب ${actor.name}.`,
    created_at: now,
  };
  const result = await dispatchWebPush(testNotif, (m) => m.userId === actor.id);
  res.json(result);
});

// ---------- Admin Product Categories Management ----------

app.get('/api/categories', requireAuth, (_req: AuthedRequest, res: Response) => {
  res.json({ categories: listCategories() });
});

app.post('/api/categories', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const name = String(req.body?.name ?? '').trim();
  if (!name) {
    res.status(400).json({ error: 'يرجى كتابة اسم الفئة أولاً' });
    return;
  }
  const existing = db.prepare('SELECT id FROM categories WHERE LOWER(name) = LOWER(?)').get(name) as
    | { id: number }
    | undefined;
  if (existing) {
    res.status(409).json({ error: 'هذه الفئة مضافة بالفعل' });
    return;
  }

  const now = new Date().toISOString();
  const info = db.prepare('INSERT INTO categories (name, created_at) VALUES (?, ?)').run(name, now);
  broadcastSync(['categories']);
  res.status(201).json({
    id: Number(info.lastInsertRowid),
    name,
    categories: listCategories(),
  });
});

app.delete('/api/categories/:id', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const catId = Number(req.params.id);
  const existing = db.prepare('SELECT id, name FROM categories WHERE id = ?').get(catId) as
    | { id: number; name: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'الفئة غير موجودة' });
    return;
  }
  if (existing.name === 'عام') {
    res.status(400).json({ error: 'لا يمكن حذف الفئة الافتراضية (عام)' });
    return;
  }

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare('INSERT OR IGNORE INTO categories (name, created_at) VALUES (?, ?)').run('عام', now);
    db.prepare("UPDATE products SET category = 'عام', updated_at = ? WHERE category = ?").run(now, existing.name);
    db.prepare('DELETE FROM categories WHERE id = ?').run(catId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  broadcastSync(['categories', 'products', 'stocktaking']);
  res.json({ deleted: true, categories: listCategories() });
});

// ---------- Best Sellers Analytics ----------

app.get('/api/analytics/best-sellers', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const rawPeriod = String(req.query.period ?? 'all').trim();
  const allowedPeriods: BestSellersPeriod[] = ['today', 'week', 'month', 'year', 'all'];
  const period: BestSellersPeriod = allowedPeriods.includes(rawPeriod as BestSellersPeriod)
    ? (rawPeriod as BestSellersPeriod)
    : 'all';
  const category = String(req.query.category ?? 'ALL').trim() || 'ALL';
  res.json(buildBestSellersReport(period, category));
});

// ---------- Suppliers & Merchants Management ----------

app.get('/api/suppliers', requireAuth, requireAdmin, (_req: AuthedRequest, res: Response) => {
  res.json(buildSuppliersDashboardData());
});

app.post('/api/suppliers', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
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
  const info = db
    .prepare('INSERT INTO suppliers (name, phone, specialty, address, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(name, phone, specialty, address, notes, now);

  broadcastSync(['suppliers']);
  res.status(201).json({ id: Number(info.lastInsertRowid), ...buildSuppliersDashboardData() });
});

app.patch('/api/suppliers/:id', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const supplierId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(supplierId) as
    | {
        id: number;
        name: string;
        phone: string | null;
        specialty: string | null;
        address: string | null;
        notes: string | null;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'المورد غير موجود' });
    return;
  }

  const name = req.body?.name !== undefined ? String(req.body.name).trim() : existing.name;
  const phone = req.body?.phone !== undefined ? String(req.body.phone ?? '').trim() || null : existing.phone;
  const specialty =
    req.body?.specialty !== undefined ? String(req.body.specialty ?? '').trim() || null : existing.specialty;
  const address = req.body?.address !== undefined ? String(req.body.address ?? '').trim() || null : existing.address;
  const notes = req.body?.notes !== undefined ? String(req.body.notes ?? '').trim() || null : existing.notes;

  if (!name) {
    res.status(400).json({ error: 'اسم المورد مطلوب' });
    return;
  }

  db.prepare('UPDATE suppliers SET name = ?, phone = ?, specialty = ?, address = ?, notes = ? WHERE id = ?').run(
    name,
    phone,
    specialty,
    address,
    notes,
    supplierId
  );

  broadcastSync(['suppliers']);
  res.json(buildSuppliersDashboardData());
});

app.delete('/api/suppliers/:id', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const supplierId = Number(req.params.id);
  const existing = db.prepare('SELECT id FROM suppliers WHERE id = ?').get(supplierId);
  if (!existing) {
    res.status(404).json({ error: 'المورد غير موجود' });
    return;
  }

  db.prepare('DELETE FROM suppliers WHERE id = ?').run(supplierId);
  broadcastSync(['suppliers']);
  res.json({ deleted: true, ...buildSuppliersDashboardData() });
});

app.post('/api/supplier-orders', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const actor = req.authUser!;
  const supplierId = Number(req.body?.supplier_id);
  const productIdRaw = req.body?.product_id;
  const productId = productIdRaw !== undefined && productIdRaw !== null && productIdRaw !== '' ? Number(productIdRaw) : null;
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

  const supplierRow = db.prepare('SELECT id FROM suppliers WHERE id = ?').get(supplierId);
  if (!supplierRow) {
    res.status(404).json({ error: 'يرجى اختيار المورد أولاً' });
    return;
  }

  if (productId !== null) {
    const prod = db
      .prepare("SELECT id, name, COALESCE(NULLIF(TRIM(category), ''), 'عام') AS category FROM products WHERE id = ?")
      .get(productId) as { id: number; name: string; category: string } | undefined;
    if (!prod) {
      res.status(404).json({ error: 'الصنف المختار غير موجود بالمخزون' });
      return;
    }
    if (!itemName) itemName = prod.name;
    if (!req.body?.category) category = prod.category;
  }

  if (!itemName || Number.isNaN(quantity) || quantity <= 0 || Number.isNaN(unitCostEgp) || unitCostEgp < 0 || Number.isNaN(paidEgp) || paidEgp < 0) {
    res.status(400).json({ error: 'يرجى مراجعة بيانات البضاعة والكمية والتكلفة' });
    return;
  }

  const totalCostEgp = Number((quantity * unitCostEgp).toFixed(2));
  const cleanPaidEgp = Number(Math.min(paidEgp, totalCostEgp).toFixed(2));
  const now = new Date().toISOString();
  const receivedAt = status === 'RECEIVED' ? now : null;

  db.exec('BEGIN');
  try {
    const info = db
      .prepare(
        `INSERT INTO supplier_orders (supplier_id, product_id, item_name, category, quantity, unit_cost_egp, total_cost_egp, paid_egp, status, order_date, expected_date, received_at, notes, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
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
        now
      );

    if (status === 'RECEIVED' && restockProduct && productId !== null) {
      if (unitCostEgp > 0) {
        db.prepare(
          'UPDATE products SET stock_quantity = stock_quantity + ?, wholesale_price = ?, updated_at = ? WHERE id = ?'
        ).run(quantity, unitCostEgp, now, productId);
      } else {
        db.prepare('UPDATE products SET stock_quantity = stock_quantity + ?, updated_at = ? WHERE id = ?').run(
          quantity,
          now,
          productId
        );
      }
    }

    db.exec('COMMIT');
    const syncScopes = status === 'RECEIVED' && restockProduct && productId !== null
      ? ['suppliers', 'products', 'stocktaking', 'dashboard', 'reports']
      : ['suppliers', 'reports'];
    broadcastSync(syncScopes);
    res.status(201).json({ id: Number(info.lastInsertRowid), ...buildSuppliersDashboardData() });
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
});

app.patch('/api/supplier-orders/:id', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const orderId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM supplier_orders WHERE id = ?').get(orderId) as
    | {
        id: number;
        product_id: number | null;
        quantity: number;
        unit_cost_egp: number;
        total_cost_egp: number;
        paid_egp: number;
        status: 'ORDERED' | 'RECEIVED';
        received_at: string | null;
        notes: string | null;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'سجل البضاعة غير موجود' });
    return;
  }

  const nextStatus =
    req.body?.status === 'RECEIVED' || req.body?.status === 'ORDERED' ? req.body.status : existing.status;

  let nextPaidRaw = existing.paid_egp;
  if (req.body?.pay_additional_egp !== undefined && req.body?.pay_additional_egp !== '') {
    const addAmt = Number(req.body.pay_additional_egp);
    if (Number.isNaN(addAmt) || addAmt < 0) {
      res.status(400).json({ error: 'المبلغ المسدد غير صالح' });
      return;
    }
    nextPaidRaw = existing.paid_egp + addAmt;
  } else if (req.body?.paid_egp !== undefined) {
    nextPaidRaw = Number(req.body.paid_egp);
    if (Number.isNaN(nextPaidRaw) || nextPaidRaw < 0) {
      res.status(400).json({ error: 'المبلغ المدفوع غير صالح' });
      return;
    }
  }

  const nextPaidEgp = Number(Math.min(nextPaidRaw, existing.total_cost_egp).toFixed(2));
  const nextNotes = req.body?.notes !== undefined ? String(req.body.notes ?? '').trim() || null : existing.notes;
  const restockProduct = Boolean(req.body?.restock_product);

  const now = new Date().toISOString();
  const nextReceivedAt = nextStatus === 'RECEIVED' ? existing.received_at ?? now : null;
  const didTransitionToReceived = existing.status !== 'RECEIVED' && nextStatus === 'RECEIVED';

  db.exec('BEGIN');
  try {
    db.prepare(
      'UPDATE supplier_orders SET status = ?, paid_egp = ?, notes = ?, received_at = ? WHERE id = ?'
    ).run(nextStatus, nextPaidEgp, nextNotes, nextReceivedAt, orderId);

    if (didTransitionToReceived && restockProduct && existing.product_id !== null) {
      if (existing.unit_cost_egp > 0) {
        db.prepare(
          'UPDATE products SET stock_quantity = stock_quantity + ?, wholesale_price = ?, updated_at = ? WHERE id = ?'
        ).run(existing.quantity, existing.unit_cost_egp, now, existing.product_id);
      } else {
        db.prepare('UPDATE products SET stock_quantity = stock_quantity + ?, updated_at = ? WHERE id = ?').run(
          existing.quantity,
          now,
          existing.product_id
        );
      }
    }

    db.exec('COMMIT');
    const syncScopes = didTransitionToReceived && restockProduct && existing.product_id !== null
      ? ['suppliers', 'products', 'stocktaking', 'dashboard', 'reports']
      : ['suppliers', 'reports'];
    broadcastSync(syncScopes);
    res.json(buildSuppliersDashboardData());
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
});

app.delete('/api/supplier-orders/:id', requireAuth, requireAdmin, (req: AuthedRequest, res: Response) => {
  const orderId = Number(req.params.id);
  const existing = db.prepare('SELECT id FROM supplier_orders WHERE id = ?').get(orderId);
  if (!existing) {
    res.status(404).json({ error: 'السجل غير موجود' });
    return;
  }
  db.prepare('DELETE FROM supplier_orders WHERE id = ?').run(orderId);
  broadcastSync(['suppliers', 'reports']);
  res.json({ deleted: true, ...buildSuppliersDashboardData() });
});

// ---------- Vite Dev / Production Static Serving ----------

const PORT = Number(process.env.PORT ?? 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.type('application/javascript');
      res.send(`
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if ("document" in globalThis) {
  document.querySelectorAll('style[data-vite-dev-id]').forEach((el) => {
    sheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
}
let lastInsertedStyle;
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement('afterend', style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id="' + CSS.escape(id) + '"]').forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`);
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Cleopatra Bazaar POS server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
