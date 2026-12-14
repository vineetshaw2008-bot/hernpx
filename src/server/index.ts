import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import type { ClientMessage, ServerMessage, Workspace } from '../shared/types.ts';
import { CoreManager } from './core-manager.ts';
import { EventLog } from './events.ts';
import { WorkspaceStore, dataDir } from './workspace.ts';

const webRoot = fileURLToPath(new URL('../web/', import.meta.url));

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  const name = host.split(':')[0].toLowerCase();
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === '::1';
}

function originAllowed(origin: string | undefined): boolean {
  if (!origin) return true; // non-browser client; token still required
  try {
    const url = new URL(origin);
    return url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1';
  } catch {
    return false;
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function tokenFrom(req: IncomingMessage, url: URL): string | null {
  const query = url.searchParams.get('token');
  if (query) return query;
  return parseCookies(req.headers.cookie).hernpx ?? null;
}

async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
  let rel = pathname === '/' ? '/index.html' : pathname;
  try {
    rel = decodeURIComponent(rel);
  } catch {
    res.writeHead(400).end('bad path');
    return;
  }
  const full = resolve(webRoot, `.${normalize(rel)}`);
  const within = full === webRoot.slice(0, -1) || full.startsWith(webRoot);
  if (!within) {
    res.writeHead(403).end('forbidden');
    return;
  }
  let file = full;
  if (!existsSync(file) || statSync(file).isDirectory()) {
    if (extname(rel)) {
      res.writeHead(404).end('not found');
      return;
    }
    file = join(webRoot, 'index.html');
    if (!existsSync(file)) {
      res.writeHead(503).end('web UI is not built (run: npm run build:web)');
      return;
    }
  }
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
    'cache-control': 'no-cache',
  });
  createReadStream(file).pipe(res);
}

export type ServerOptions = {
  token: string;
  port: number;
  host?: string;
  binary: string;
  log?: (line: string) => void;
};

export type HernpxServer = {
  port: number;
  url: string;
  core: CoreManager;
  close: () => Promise<void>;
};

export async function startServer(opts: ServerOptions): Promise<HernpxServer> {
  const log = opts.log ?? (() => {});
  const host = opts.host ?? '127.0.0.1';
  const token = opts.token;
  const workspace = new WorkspaceStore();
  const events = new EventLog();
  const core = new CoreManager(opts.binary, log);
  const sockets = new Set<WebSocket>();

  const server = createServer((req, res) => {
    void handleHttp(req, res);
  });

  async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    if (!isLoopbackHost(req.headers.host)) {
      res.writeHead(421).end('hernpx only serves loopback hosts');
      return;
    }
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader(
      'content-security-policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ws: wss:",
    );

    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      return;
    }

    if (url.pathname === '/auth') {
      const supplied = url.searchParams.get('token') ?? '';
      if (supplied !== token) {
        res.writeHead(401).end('bad token');
        return;
      }
      res.writeHead(302, {
        'set-cookie': `hernpx=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`,
        location: '/',
      });
      res.end();
      return;
    }

    if (tokenFrom(req, url) !== token) {
      res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' }).end(
        `<!doctype html><title>hernpx</title><body style="font-family:system-ui;padding:2rem;max-width:40rem">
         <h1>hernpx is locked</h1><p>Open the URL printed in your terminal. It contains a one-time token.</p></body>`,
      );
      return;
    }

    if (url.pathname === '/api/state') {
      const payload = {
        core: core.info,
        terminals: core.terminals,
        workspace: workspace.get(),
        activity: events.list(),
      };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
      return;
    }

    await serveStatic(req, res, url.pathname);
  }

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    if (!isLoopbackHost(req.headers.host) || !originAllowed(req.headers.origin) || tokenFrom(req, url) !== token) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws: WebSocket) => {
    sockets.add(ws);
    const streams = new Map<
      string,
      { terminal: string; close: () => void; resize: (c: number, r: number) => void; write: (data: Buffer) => void }
    >();

    const send = (msg: ServerMessage) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    };

    send({
      type: 'ready',
      core: core.info,
      terminals: core.terminals,
      workspace: workspace.get(),
      activity: events.list(),
    });

    ws.on('message', async (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return;
      }
      try {
        switch (msg.type) {
          case 'attach': {
            const existing = streams.get(msg.paneId);
            if (existing) existing.close();
            streams.delete(msg.paneId);
            const handle = await core.attach(
              msg.terminal,
              clamp(msg.cols),
              clamp(msg.rows),
              (chunk) => send({ type: 'output', paneId: msg.paneId, data: chunk.toString('base64') }),
              (reason) => {
                streams.delete(msg.paneId);
                send({ type: 'exit', paneId: msg.paneId, reason });
              },
            );
            streams.set(msg.paneId, {
              terminal: msg.terminal,
              close: handle.close,
              resize: handle.resize,
              write: handle.write,
            });
            break;
          }
          case 'detach': {
            streams.get(msg.paneId)?.close();
            streams.delete(msg.paneId);
            break;
          }
          case 'input': {
            const stream = streams.get(msg.paneId);
            if (stream) stream.write(Buffer.from(msg.data, 'utf8'));
            break;
          }
          case 'resize': {
            streams.get(msg.paneId)?.resize(clamp(msg.cols), clamp(msg.rows));
            break;
          }
          case 'run': {
            const terminal = await core.run({
              line: msg.line,
              name: msg.name,
              cwd: msg.cwd,
              cols: clamp(msg.cols),
              rows: clamp(msg.rows),
            });
            send({ type: 'ran', paneId: msg.paneId, terminal });
            break;
          }
          case 'kill': {
            await core.kill(msg.terminal);
            break;
          }
          case 'save-workspace': {
            const clean = workspace.set(msg.workspace);
            if (!clean) send({ type: 'error', message: 'invalid workspace' });
            break;
          }
          default:
            break;
        }
      } catch (err) {
        send({ type: 'error', message: String(err instanceof Error ? err.message : err), paneId: 'paneId' in msg ? msg.paneId : undefined });
      }
    });

    ws.on('close', () => {
      sockets.delete(ws);
      for (const stream of streams.values()) stream.close();
      streams.clear();
    });
  });

  const broadcast = (msg: ServerMessage) => {
    const text = JSON.stringify(msg);
    for (const ws of sockets) if (ws.readyState === WebSocket.OPEN) ws.send(text);
  };

  core.on('terminals', (terminals) => broadcast({ type: 'terminals', terminals }));
  core.on('activity', (event) => {
    events.append(event);
    broadcast({ type: 'activity', event });
  });
  core.on('status', (status: { connected: boolean; error?: string }) => {
    log(status.connected ? 'core connected' : `core offline: ${status.error ?? ''}`);
  });

  await new Promise<void>((resolveListen) => server.listen(opts.port, host, resolveListen));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : opts.port;

  void core.start();
  log(`data: ${dataDir()}`);

  return {
    port,
    url: `http://${host}:${port}`,
    core,
    close: async () => {
      for (const ws of sockets) ws.close();
      core.stop();
      workspace.flush();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

function clamp(n: number): number {
  return Math.max(1, Math.min(2000, Math.floor(n) || 80));
}
