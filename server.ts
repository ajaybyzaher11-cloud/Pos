import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { createExpressApp, renderBrandedIndexHtml, setRealtimeHooks } from './server/app.ts';
import type { RealtimeClientMeta } from './server/app.ts';
import { verifyToken } from './server/auth.ts';
import { ensureDbReady } from './server/db.ts';
import { getUserById } from './server/queries.ts';
import type { LiveNotification, UserRole } from './src/types.ts';

const app = createExpressApp();
const onVercel = process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);
const isProduction = process.env.NODE_ENV === 'production';
const rawPort = Number(process.env.PORT ?? 3000);
const PORT = !isProduction && rawPort === 8080 ? 3000 : Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 3000;

function mountProductionStatic(targetApp: express.Express): void {
  const distDir = path.resolve(process.cwd(), 'dist');
  const distIndexPath = path.join(distDir, 'index.html');
  targetApp.use(express.static(distDir, { index: false }));
  targetApp.get('*', async (req: Request, res: Response) => {
    if (req.path.startsWith('/api/')) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    try {
      if (!fs.existsSync(distIndexPath)) {
        res.status(503).type('text/plain; charset=utf-8').send('Frontend build not found');
        return;
      }
      const rawHtml = fs.readFileSync(distIndexPath, 'utf8');
      const branded = await renderBrandedIndexHtml(rawHtml);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.status(200).send(branded);
    } catch {
      if (fs.existsSync(distIndexPath)) {
        res.sendFile(distIndexPath);
      } else {
        res.status(500).type('text/plain; charset=utf-8').send('Failed to render index.html');
      }
    }
  });
}

if (onVercel) {
  mountProductionStatic(app);
}

async function startServer() {
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });
  const wsClients = new Map<WebSocket, RealtimeClientMeta>();

  wss.on('connection', (socket) => {
    socket.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; token?: string };
        if (msg.type === 'auth' && typeof msg.token === 'string') {
          const payload = verifyToken(msg.token);
          if (!payload) {
            socket.close(4001, 'Unauthorized');
            return;
          }
          const user = await getUserById(payload.userId);
          if (!user || !user.is_active) {
            socket.close(4001, 'Inactive');
            return;
          }
          wsClients.set(socket, { userId: Number(user.id), role: user.role });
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

  setRealtimeHooks({
    broadcastSync(scopes: string[], roles?: UserRole[], targetUserIds?: number[]) {
      const payload = JSON.stringify({ type: 'sync', scopes });
      for (const [client, meta] of wsClients.entries()) {
        if (client.readyState !== WebSocket.OPEN) continue;
        if (roles && !roles.includes(meta.role)) continue;
        if (targetUserIds && !targetUserIds.includes(meta.userId)) continue;
        client.send(payload);
      }
    },
    sendWsNotification(
      notification: LiveNotification,
      filterFn: (meta: RealtimeClientMeta) => boolean
    ) {
      const payload = JSON.stringify({ type: 'notification', notification });
      for (const [client, meta] of wsClients.entries()) {
        if (client.readyState !== WebSocket.OPEN) continue;
        if (filterFn(meta)) {
          client.send(payload);
        }
      }
    },
    disconnectUser(userId: number) {
      for (const [client, meta] of wsClients.entries()) {
        if (meta.userId === userId) {
          client.close(4001, 'Account deleted');
          wsClients.delete(client);
        }
      }
    },
  });

  await ensureDbReady();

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

    app.get(['/', '/index.html'], async (req: Request, res: Response, next) => {
      try {
        const indexPath = path.resolve(process.cwd(), 'index.html');
        const rawHtml = fs.readFileSync(indexPath, 'utf8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        const branded = await renderBrandedIndexHtml(transformed);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.status(200).send(branded);
      } catch (err) {
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    mountProductionStatic(app);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`POS server running on http://0.0.0.0:${PORT}`);
  });
}

if (!onVercel) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

export default app;
