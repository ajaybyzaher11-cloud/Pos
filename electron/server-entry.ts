import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { createExpressApp, renderBrandedIndexHtml, setRealtimeHooks } from '../server/app.ts';
import type { RealtimeClientMeta } from '../server/app.ts';
import { verifyToken } from '../server/auth.ts';
import { ensureDbReady } from '../server/db.ts';
import { getUserById } from '../server/queries.ts';
import type { LiveNotification, UserRole } from '../src/types.ts';

export interface DesktopServerOptions {
  host?: string;
  port?: number;
  dataDir: string;
  distDir: string;
}

export interface DesktopServerHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
}

export async function startDesktopServer(options: DesktopServerOptions): Promise<DesktopServerHandle> {
  const host = options.host || '127.0.0.1';
  const preferredPort = Number.isFinite(options.port) && (options.port ?? 0) > 0 ? Number(options.port) : 43127;

  process.env.DATA_DIR = path.resolve(options.dataDir);
  process.env.DIST_DIR = path.resolve(options.distDir);
  process.env.NODE_ENV = 'production';

  await ensureDbReady();

  const app = createExpressApp();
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

  const distDir = path.resolve(options.distDir);
  const distIndexPath = path.join(distDir, 'index.html');
  app.use(express.static(distDir, { index: false }));
  app.get('*', async (_req: Request, res: Response) => {
    try {
      const rawHtml = fs.readFileSync(distIndexPath, 'utf8');
      const branded = await renderBrandedIndexHtml(rawHtml);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.status(200).send(branded);
    } catch {
      res.sendFile(distIndexPath);
    }
  });

  const listenOnPort = (port: number) =>
    new Promise<number>((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address() as AddressInfo | null;
        resolve(addr?.port ?? port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });

  let actualPort: number;
  try {
    actualPort = await listenOnPort(preferredPort);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EADDRINUSE' && preferredPort !== 0) {
      actualPort = await listenOnPort(0);
    } else {
      throw err;
    }
  }

  return {
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of wsClients.keys()) {
          try {
            client.close(1001, 'Server shutting down');
          } catch {
            // ignore
          }
        }
        wsClients.clear();
        wss.close(() => {
          server.close(() => resolve());
        });
      }),
  };
}
