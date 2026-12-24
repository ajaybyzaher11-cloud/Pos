import { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const APP_ID = 'com.pos.bazaar.desktop';
const DEFAULT_APP_TITLE = 'نظام إدارة المبيعات والمخزون';
const DEFAULT_LOCAL_PORT = 43127;

let mainWindow = null;
let settingsWindow = null;
let tray = null;
let serverHandle = null;
let activeAppOrigin = '';
let isQuitting = false;

function getConfigPath() {
  return path.join(app.getPath('userData'), 'desktop-config.json');
}

function getDataDir() {
  const dir = path.join(app.getPath('userData'), 'pos-data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getDistDir() {
  return path.resolve(app.getAppPath(), 'dist');
}

function getAppIconPath() {
  const candidates = [
    path.join(getDistDir(), 'pwa-512x512.png'),
    path.join(app.getAppPath(), 'public', 'pwa-512x512.png'),
    path.join(getDistDir(), 'pwa-192x192.png'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || undefined;
}

function loadDesktopConfig() {
  const defaults = {
    mode: 'local',
    remoteUrl: '',
    bounds: { width: 1280, height: 820, maximized: true },
  };
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    const parsed = JSON.parse(raw);
    const mode = parsed?.mode === 'remote' ? 'remote' : 'local';
    const remoteUrl = normalizeRemoteUrl(parsed?.remoteUrl || '');
    const bounds = parsed?.bounds && typeof parsed.bounds === 'object' ? parsed.bounds : defaults.bounds;
    return {
      mode: mode === 'remote' && remoteUrl ? 'remote' : 'local',
      remoteUrl,
      bounds: {
        width: Number.isFinite(bounds.width) && bounds.width >= 900 ? bounds.width : 1280,
        height: Number.isFinite(bounds.height) && bounds.height >= 640 ? bounds.height : 820,
        maximized: Boolean(bounds.maximized),
      },
    };
  } catch {
    return defaults;
  }
}

function saveDesktopConfig(nextConfig) {
  try {
    const dir = path.dirname(getConfigPath());
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(getConfigPath(), JSON.stringify(nextConfig, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save desktop config:', err);
  }
}

function normalizeRemoteUrl(raw) {
  if (!raw || typeof raw !== 'string') return '';
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function buildAppUrl(baseUrl) {
  const u = new URL(baseUrl);
  if (!u.searchParams.has('source')) {
    u.searchParams.set('source', 'pwa');
  }
  return u.toString();
}

function isSameOrigin(targetUrl, origin) {
  if (!origin) return false;
  try {
    return new URL(targetUrl).origin === origin;
  } catch {
    return false;
  }
}

function openSafeExternal(targetUrl) {
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      void shell.openExternal(parsed.toString());
    }
  } catch {
    // ignore invalid URLs
  }
}

function createServerConfigWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus();
    return;
  }
  const iconPath = getAppIconPath();
  settingsWindow = new BrowserWindow({
    width: 480,
    height: 520,
    resizable: false,
    minimizable: false,
    maximizable: false,
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    modal: Boolean(mainWindow && !mainWindow.isDestroyed()),
    title: 'إعدادات الاتصال بالخادم',
    autoHideMenuBar: true,
    icon: iconPath,
    backgroundColor: '#F6F5F0',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWindow.loadFile(path.join(__dirname, 'server-config.html'));
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

function buildApplicationMenu() {
  const template = [
    {
      label: 'ملف',
      submenu: [
        {
          label: 'إعدادات الاتصال بالخادم...',
          click: () => createServerConfigWindow(),
        },
        {
          label: 'فتح مجلد البيانات المحلية',
          click: () => void shell.openPath(getDataDir()),
        },
        { type: 'separator' },
        {
          label: 'طباعة الصفحة الحالية',
          accelerator: 'CmdOrCtrl+P',
          click: () => mainWindow?.webContents.print(),
        },
        { type: 'separator' },
        {
          label: 'خروج',
          accelerator: process.platform === 'darwin' ? 'Cmd+Q' : 'Alt+F4',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ],
    },
    {
      label: 'عرض',
      submenu: [
        { label: 'إعادة تحميل', accelerator: 'CmdOrCtrl+R', role: 'reload' },
        { label: 'إعادة تحميل كاملة', accelerator: 'CmdOrCtrl+Shift+R', role: 'forceReload' },
        { type: 'separator' },
        { label: 'تكبير العرض', accelerator: 'CmdOrCtrl+Plus', role: 'zoomIn' },
        { label: 'تصغير العرض', accelerator: 'CmdOrCtrl+-', role: 'zoomOut' },
        { label: 'الحجم الافتراضي', accelerator: 'CmdOrCtrl+0', role: 'resetZoom' },
        { type: 'separator' },
        { label: 'ملء الشاشة', accelerator: 'F11', role: 'togglefullscreen' },
      ],
    },
    {
      label: 'مساعدة',
      submenu: [
        {
          label: 'حول التطبيق',
          click: () => {
            const cfg = loadDesktopConfig();
            void dialog.showMessageBox(mainWindow ?? undefined, {
              type: 'info',
              title: DEFAULT_APP_TITLE,
              message: DEFAULT_APP_TITLE,
              detail:
                cfg.mode === 'remote'
                  ? `الإصدار: ${app.getVersion()}\nوضع التشغيل: سحابي متصل (${cfg.remoteUrl})`
                  : `الإصدار: ${app.getVersion()}\nوضع التشغيل: محلي مستقل (يعمل بدون إنترنت)\nمجلد البيانات: ${getDataDir()}`,
              buttons: ['حسناً'],
            });
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function setupSystemTray() {
  if (tray) return;
  const iconPath = getAppIconPath();
  if (!iconPath) return;
  try {
    let image = nativeImage.createFromPath(iconPath);
    if (process.platform === 'darwin' || process.platform === 'win32') {
      image = image.resize({ width: 16, height: 16 });
    }
    tray = new Tray(image);
    tray.setToolTip(DEFAULT_APP_TITLE);
    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'فتح البرنامج',
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      {
        label: 'إعدادات الاتصال بالخادم...',
        click: () => createServerConfigWindow(),
      },
      {
        label: 'إعادة تحميل',
        click: () => mainWindow?.reload(),
      },
      { type: 'separator' },
      {
        label: 'إغلاق البرنامج نهائياً',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(contextMenu);
    tray.on('click', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch (err) {
    console.warn('Tray init skipped:', err);
  }
}

async function stopEmbeddedServer() {
  if (!serverHandle) return;
  const handle = serverHandle;
  serverHandle = null;
  try {
    await handle.close();
  } catch {
    // ignore shutdown errors
  }
}

async function startEmbeddedServer() {
  if (serverHandle) return serverHandle;
  const serverBundlePath = path.join(__dirname, 'dist-server', 'server.cjs');
  const { startDesktopServer } = require(serverBundlePath);
  const handle = await startDesktopServer({
    host: '127.0.0.1',
    port: DEFAULT_LOCAL_PORT,
    dataDir: getDataDir(),
    distDir: getDistDir(),
  });
  serverHandle = handle;
  return handle;
}

async function resolveTargetUrl() {
  const cfg = loadDesktopConfig();
  if (cfg.mode === 'remote' && cfg.remoteUrl) {
    const normalized = normalizeRemoteUrl(cfg.remoteUrl);
    if (normalized) {
      return {
        url: buildAppUrl(normalized),
        origin: new URL(normalized).origin,
        mode: 'remote',
      };
    }
  }
  const srv = await startEmbeddedServer();
  return {
    url: buildAppUrl(srv.url),
    origin: new URL(srv.url).origin,
    mode: 'local',
  };
}

function registerIpcHandlers() {
  ipcMain.handle('desktop:get-config', () => {
    const cfg = loadDesktopConfig();
    return {
      mode: cfg.mode,
      remoteUrl: cfg.remoteUrl,
      dataDir: getDataDir(),
    };
  });

  ipcMain.handle('desktop:open-data-folder', async () => {
    await shell.openPath(getDataDir());
  });

  ipcMain.handle('desktop:close-settings', () => {
    settingsWindow?.close();
  });

  ipcMain.handle('desktop:save-config', async (_event, payload) => {
    const mode = payload?.mode === 'remote' ? 'remote' : 'local';
    let remoteUrl = '';
    if (mode === 'remote') {
      remoteUrl = normalizeRemoteUrl(payload?.remoteUrl || '');
      if (!remoteUrl) {
        throw new Error('يرجى إدخال رابط خادم صالح يبدأ بـ https:// أو http://');
      }
    }
    const existing = loadDesktopConfig();
    saveDesktopConfig({
      ...existing,
      mode,
      remoteUrl,
    });
    settingsWindow?.close();
    await stopEmbeddedServer();
    app.relaunch();
    isQuitting = true;
    app.quit();
  });
}

async function createMainWindow() {
  const cfg = loadDesktopConfig();
  const iconPath = getAppIconPath();

  const target = await resolveTargetUrl();
  activeAppOrigin = target.origin;

  mainWindow = new BrowserWindow({
    width: cfg.bounds.width,
    height: cfg.bounds.height,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: DEFAULT_APP_TITLE,
    icon: iconPath,
    backgroundColor: '#F6F5F0',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  const ses = mainWindow.webContents.session;
  ses.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const requestingUrl = details?.requestingUrl || '';
    const trustedOrigin = !requestingUrl || isSameOrigin(requestingUrl, activeAppOrigin);
    if (trustedOrigin && (permission === 'media' || permission === 'notifications' || permission === 'fullscreen' || permission === 'clipboard-sanitized-write')) {
      callback(true);
      return;
    }
    callback(false);
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSameOrigin(url, activeAppOrigin)) {
      return { action: 'allow' };
    }
    openSafeExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isSameOrigin(url, activeAppOrigin)) {
      event.preventDefault();
      openSafeExternal(url);
    }
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    if (target.mode === 'remote') {
      void dialog
        .showMessageBox(mainWindow, {
          type: 'warning',
          title: 'تعذر الاتصال بالخادم السحابي',
          message: 'تعذر فتح رابط النظام السحابي حالياً.',
          detail: `السبب: ${errorDescription}\nيمكنك إعادة المحاولة أو فتح إعدادات الخادم للتبديل للوضع المحلي المستقل.`,
          buttons: ['إعدادات الاتصال', 'إعادة المحاولة', 'إغلاق'],
          defaultId: 0,
        })
        .then(({ response }) => {
          if (response === 0) {
            createServerConfigWindow();
          } else if (response === 1) {
            mainWindow?.loadURL(target.url);
          }
        });
    }
  });

  const persistBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const latest = loadDesktopConfig();
    const maximized = mainWindow.isMaximized();
    const bounds = maximized ? latest.bounds : mainWindow.getBounds();
    saveDesktopConfig({
      ...latest,
      bounds: {
        width: bounds.width,
        height: bounds.height,
        maximized,
      },
    });
  };

  mainWindow.on('resize', persistBounds);
  mainWindow.on('close', () => {
    persistBounds();
  });

  mainWindow.once('ready-to-show', () => {
    if (cfg.bounds.maximized) {
      mainWindow?.maximize();
    }
    mainWindow?.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(target.url);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.setAppUserModelId(APP_ID);
  app.setName(DEFAULT_APP_TITLE);

  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    registerIpcHandlers();
    buildApplicationMenu();
    setupSystemTray();
    try {
      await createMainWindow();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      dialog.showErrorBox(DEFAULT_APP_TITLE, `تعذر تشغيل البرنامج:\n${msg}`);
      app.quit();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createMainWindow();
      }
    });
  });

  app.on('before-quit', async (event) => {
    if (!isQuitting && serverHandle) {
      event.preventDefault();
      isQuitting = true;
      await stopEmbeddedServer();
      app.quit();
      return;
    }
    isQuitting = true;
  });

  app.on('window-all-closed', async () => {
    if (process.platform !== 'darwin') {
      await stopEmbeddedServer();
      app.quit();
    }
  });
}
