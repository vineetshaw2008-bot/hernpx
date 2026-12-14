#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { resolveCoreBinary } from './core/binary.ts';
import { startServer } from './server/index.ts';

const VERSION = '0.0.1';

type Args = {
  port: number;
  open: boolean;
  core?: string;
  help: boolean;
};

function parseArgs(argv: string[]): Args {
  const args: Args = { port: Number(process.env.HERNPX_PORT ?? 4700), open: process.env.HERNPX_OPEN !== '0', help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--no-open') args.open = false;
    else if (arg === '--open') args.open = true;
    else if ((arg === '--port' || arg === '-p') && argv[i + 1]) args.port = Number(argv[++i]);
    else if (arg.startsWith('--port=')) args.port = Number(arg.slice(7));
    else if (arg === '--core' && argv[i + 1]) args.core = argv[++i];
    else if (arg.startsWith('--core=')) args.core = arg.slice(7);
    else if ((arg === '--data-dir' || arg === '--data') && argv[i + 1]) process.env.HERNPX_DATA_DIR = argv[++i];
    else if (arg.startsWith('--data-dir=')) process.env.HERNPX_DATA_DIR = arg.slice(11);
  }
  return args;
}

const HELP = `hernpx ${VERSION} — a browser workspace for Herdr cores

Usage:
  npx hernpx@latest [options]

Options:
  -p, --port <n>      port to listen on (default 4700, 0 picks a free one)
      --no-open       do not open a browser
      --core <path>   use this herdr-core binary instead of resolving one
      --data-dir <p>  state directory (default ~/.hernpx)
  -h, --help          show this help

Environment:
  HERNPX_CORE_BIN     core binary override (same as --core)
  HERNPX_PORT         default port
  HERNPX_DATA_DIR     state directory
  HERNPX_OPEN=0       never open a browser

The URL printed on start contains a one-time token. The browser gets an
HttpOnly cookie; the server only answers on loopback.`;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }

  const log = (line: string) => console.log(`[hernpx] ${line}`);
  if (args.core) process.env.HERNPX_CORE_BIN = args.core;

  log('resolving herdr-core…');
  const binary = await resolveCoreBinary({ log });
  log(`core: ${binary.path} (${binary.version}, ${binary.source})`);

  const token = process.env.HERNPX_TOKEN ?? randomBytes(32).toString('base64url');
  const server = await startServer({ token, port: args.port, binary: binary.path, log });
  const url = `${server.url}/auth?token=${encodeURIComponent(token)}`;

  console.log('');
  console.log(`  hernpx ${VERSION}  ·  ${server.url}`);
  console.log('');
  console.log(`  open:  ${url}`);
  console.log('');
  console.log('  ctrl-c stops this server; terminals keep running in the core.');
  console.log('');

  if (args.open) openBrowser(url);

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    console.log('\n[hernpx] shutting down…');
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

function openBrowser(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const argv = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(cmd, argv, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    /* no browser available; the URL is printed */
  }
}

main().catch((err) => {
  console.error(`[hernpx] fatal: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
