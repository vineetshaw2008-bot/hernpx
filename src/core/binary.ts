import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { get } from 'node:https';

export const PINNED_VERSION = '0.1.23';
const MANIFEST_URL = 'https://releases.herdr.dev/core/latest.json';

export type BinaryInfo = { path: string; version: string; source: 'env' | 'cache' | 'path' | 'downloaded' };

type Target = { url: string; sha256?: string };
type Manifest = { version?: string; targets?: Record<string, Target> };

function makeExecutable(path: string): void {
  try {
    chmodSync(path, 0o755);
  } catch {
    /* ignore */
  }
}

/** Runs `--version` and only trusts output beginning with `hc `. */
function probe(path: string): string | null {
  try {
    const out = spawnSync(path, ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (out.status !== 0) return null;
    const text = `${out.stdout}${out.stderr}`.trim();
    return /^hc \d+\.\d+\.\d+/.test(text) ? text : null;
  } catch {
    return null;
  }
}

function findOnPath(): string | null {
  for (const name of ['herdr-core', 'hc']) {
    try {
      const out = execFileSync('which', [name], { encoding: 'utf8', timeout: 5000 }).trim();
      if (out && probe(out)) return out;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

function platformTarget(): string {
  const arch = process.arch === 'x64' ? 'x86_64' : process.arch === 'arm64' ? 'aarch64' : process.arch;
  if (process.platform === 'linux') return `linux-${arch}`;
  if (process.platform === 'darwin') return `macos-${arch}`;
  throw new Error(
    `unsupported platform ${process.platform}-${process.arch}; install herdr-core manually and set HERNPX_CORE_BIN`,
  );
}

/**
 * Node's fetch tries IPv6 first here and times out on some networks; a plain
 * https request pinned to IPv4 is boring and reliable.
 */
function httpsGet(url: string, timeoutMs: number, redirects = 0): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('too many redirects'));
    const req = get(url, { family: 4, timeout: timeoutMs }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        resolve(httpsGet(next, timeoutMs, redirects + 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        return;
      }
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
  });
}

async function fetchManifest(): Promise<Manifest> {
  let last: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const body = await httpsGet(MANIFEST_URL, 20_000);
      return JSON.parse(body.toString('utf8')) as Manifest;
    } catch (err) {
      last = err;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw new Error(`could not read ${MANIFEST_URL}: ${String(last)}`);
}

async function downloadCore(destDir: string, log: (line: string) => void): Promise<string> {
  mkdirSync(destDir, { recursive: true });
  const manifest = await fetchManifest();
  const targetKey = platformTarget();
  const target = manifest.targets?.[targetKey];
  if (!target?.url) throw new Error(`release ${manifest.version ?? '?'} has no target ${targetKey}`);

  log(`downloading herdr-core ${manifest.version ?? ''} (${targetKey})…`);
  let lastError: unknown;
  let bytes: Buffer | null = null;
  for (let attempt = 0; attempt < 4 && !bytes; attempt++) {
    try {
      bytes = await httpsGet(target.url, 180_000);
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  if (!bytes) throw new Error(`could not download herdr-core: ${String(lastError)}`);

  if (target.sha256) {
    const got = createHash('sha256').update(bytes).digest('hex');
    if (got !== target.sha256.toLowerCase()) throw new Error(`checksum mismatch for ${targetKey}`);
  }

  const archive = join(destDir, 'core.download');
  writeFileSync(archive, bytes);

  const unpack = join(destDir, 'unpack');
  mkdirSync(unpack, { recursive: true });
  const extracted = spawnSync('tar', ['-xzf', archive, '-C', unpack], { encoding: 'utf8' });
  if (extracted.status !== 0) throw new Error(`tar failed: ${extracted.stderr}`);

  const binary = join(unpack, 'herdr-core');
  if (!existsSync(binary)) throw new Error('archive did not contain herdr-core');
  const out = join(destDir, 'herdr-core');
  renameSync(binary, out);
  makeExecutable(out);
  try {
    rmSync(archive, { force: true });
    rmSync(unpack, { recursive: true, force: true });
  } catch {
    /* leftovers are harmless */
  }
  if (!probe(out)) throw new Error('downloaded herdr-core does not report an hc version');
  return out;
}

/**
 * Finds a usable core binary: explicit env override, our pinned cache, PATH,
 * then downloads the pinned release into ~/.hernpx/bin.
 */
export async function resolveCoreBinary(opts: { log?: (line: string) => void } = {}): Promise<BinaryInfo> {
  const log = opts.log ?? (() => {});

  const envPath = process.env.HERNPX_CORE_BIN;
  if (envPath) {
    const version = probe(envPath);
    if (!version) throw new Error(`HERNPX_CORE_BIN=${envPath} is not a working herdr-core (hc ...)`);
    return { path: envPath, version, source: 'env' };
  }

  const cacheDir = join(homedir(), '.hernpx', 'bin');
  const cached = join(cacheDir, 'herdr-core');
  if (existsSync(cached)) {
    const version = probe(cached);
    if (version) return { path: cached, version, source: 'cache' };
  }

  const onPath = findOnPath();
  if (onPath) return { path: onPath, version: probe(onPath) ?? 'unknown', source: 'path' };

  const downloaded = await downloadCore(cacheDir, log);
  return { path: downloaded, version: probe(downloaded) ?? 'unknown', source: 'downloaded' };
}

export function cachedBinaryPath(): string {
  return join(homedir(), '.hernpx', 'bin', 'herdr-core');
}
