import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { FrameDecoder, KIND, encodeFrame, type Frame } from './framed.ts';

export type Json = Record<string, unknown>;

export type TerminalInfo = {
  address: string;
  name?: string | null;
  title?: string;
  agent?: string;
  state?: string;
  reason?: string | null;
  turn?: number;
  labels?: Record<string, string>;
  argv?: string[];
  cwd?: string;
  cols?: number;
  rows?: number;
  created_ms?: number;
  finished_ms?: number | null;
  exit_code?: number | null;
  keep?: boolean;
  parent?: string | null;
  foreground?: { argv?: string[]; cwd?: string; title?: string } | null;
  status?: { state: string; title?: string; msg?: string; progress?: number | null; kind?: string | null; app?: string } | null;
};

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export class AttachStream extends EventEmitter {
  readonly channel: number;
  private queue: Buffer[] = [];
  private queuedBytes = 0;
  private ended: Json | null | undefined = undefined;

  constructor(
    private client: CoreClient,
    channel: number,
    readonly terminal: string,
  ) {
    super();
    this.channel = channel;
  }

  /** Frames can beat the consumer's listeners; hold them until someone listens. */
  pushData(payload: Buffer): void {
    this.queue.push(payload);
    this.queuedBytes += payload.length;
    this.flush();
  }

  pushClose(reason: Json | null): void {
    this.ended = reason;
    this.flush();
  }

  on(event: 'data', listener: (payload: Buffer) => void): this;
  on(event: 'close', listener: (reason: Json | null) => void): this;
  on(event: string | symbol, listener: (...args: never[]) => void): this {
    super.on(event, listener as (...args: unknown[]) => void);
    this.flush();
    return this;
  }

  private flush(): void {
    while (this.listenerCount('data') > 0 && this.queue.length > 0) {
      const payload = this.queue.shift()!;
      this.queuedBytes -= payload.length;
      this.emit('data', payload);
    }
    if (this.ended !== undefined && this.listenerCount('close') > 0) {
      const reason = this.ended;
      this.ended = undefined;
      this.emit('close', reason);
    }
  }

  write(data: Buffer | string): void {
    this.client.sendFrame(this.channel, KIND.DATA, data);
  }

  resize(cols: number, rows: number): void {
    const payload = Buffer.allocUnsafe(4);
    payload.writeUInt16LE(cols, 0);
    payload.writeUInt16LE(rows, 2);
    this.client.sendFrame(this.channel, KIND.RESIZE, payload);
  }

  focus(focused: boolean): void {
    this.client.sendFrame(this.channel, KIND.FOCUS, Buffer.from([focused ? 1 : 0]));
  }

  close(): void {
    this.client.sendFrame(this.channel, KIND.CLOSE, Buffer.alloc(0));
    this.client.streams.delete(this.channel);
  }
}

export type CoreClientOptions = {
  binary: string;
  env?: NodeJS.ProcessEnv;
  onLog?: (line: string) => void;
};

/**
 * One JSON-RPC connection to a core (`herdr-core connect`).
 * Speaks plain JSON lines for `hello`, then the framed binary protocol.
 */
export class CoreClient extends EventEmitter {
  readonly streams = new Map<number, AttachStream>();
  private rawChannels = new Map<number, (payload: Buffer) => void>();
  private orphanRaw = new Map<number, Buffer[]>();
  private orphans = new Map<number, Frame[]>();
  private child: ChildProcessWithoutNullStreams | null = null;
  private decoder = new FrameDecoder();
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private nextId = 1;
  private helloId = 1;
  private framed = false;
  private pending = new Map<number, Pending>();
  private closed = false;

  constructor(private readonly opts: CoreClientOptions) {
    super();
  }

  get isConnected(): boolean {
    return this.framed && this.child !== null && !this.closed;
  }

  async connect(timeoutMs = 20_000): Promise<{ version: string; coreId: string; coreName: string; methods: string[] }> {
    if (this.child) throw new Error('already connected');
    const child = spawn(this.opts.binary, ['connect'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: this.opts.env ?? process.env,
    });
    this.child = child;

    child.stdout.on('data', (chunk: Buffer) => this.onData(chunk));
    child.stderr.on('data', (chunk: Buffer) => this.opts.onLog?.(`core: ${chunk.toString().trim()}`));
    child.on('exit', (code, signal) => {
      const wasConnected = this.framed;
      this.shutdown(new Error(`core connection exited (${code ?? signal})`));
      if (wasConnected) this.emit('disconnect', new Error(`core connection exited (${code ?? signal})`));
    });
    child.stdin.on('error', () => {});

    const hello = (await this.rawRequest('hello', { framed: true }, timeoutMs)) as {
      version: string;
      core: { id: string; name: string };
      methods: string[];
    };
    this.framed = true;
    this.helloId = 0;

    return { version: hello.version, coreId: hello.core?.id ?? 'unknown', coreName: hello.core?.name ?? '', methods: hello.methods ?? [] };
  }

  request(method: string, params: Json = {}, timeoutMs = 20_000): Promise<unknown> {
    if (!this.framed) return this.rawRequest(method, params, timeoutMs);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.sendFrame(0, KIND.DATA, JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  sendFrame(channel: number, kind: number, payload: Buffer | string): void {
    if (!this.child?.stdin.writable) return;
    this.child.stdin.write(encodeFrame(channel, kind, payload));
  }

  async attach(
    terminal: string,
    opts: { cols: number; rows: number; history?: number; observe?: boolean; resumed?: unknown },
  ): Promise<AttachStream> {
    const result = (await this.request('terminal.attach', {
      terminal,
      cols: opts.cols,
      rows: opts.rows,
      history: opts.history,
      observe: opts.observe ?? false,
      resumed: opts.resumed,
    })) as { channel: number };
    const stream = new AttachStream(this, result.channel, terminal);
    this.streams.set(result.channel, stream);
    this.orphanRaw.delete(result.channel);
    // First paint can arrive in the same read as the attach reply.
    const early = this.orphans.get(result.channel);
    if (early) {
      this.orphans.delete(result.channel);
      for (const frame of early) this.handleFrame(frame);
    }
    return stream;
  }

  /**
   * Subscribes to core fact changes. Events arrive as JSON lines on a framed
   * channel; this normalizes them into `event` emitter calls.
   */
  async subscribeEvents(params: Json = {}): Promise<{ seq: number; terminals: TerminalInfo[]; unsubscribe: () => void }> {
    const result = (await this.request('events.subscribe', params)) as {
      channel?: number | null;
      seq: number;
      terminals: TerminalInfo[];
    };
    let buffer = '';
    const channel = result.channel ?? 0;
    const handler = (payload: Buffer) => {
      buffer += payload.toString('utf8');
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as Json;
          if (msg.method === 'event' && msg.params) this.emit('event', msg.params);
          else if (msg.method === 'heartbeat') this.emit('heartbeat', msg.params);
          else if (msg.method === 'missed') this.emit('missed', msg.params);
        } catch {
          /* ignore malformed lines */
        }
      }
    };
    if (channel) {
      this.rawChannels.set(channel, handler);
      this.orphans.delete(channel);
      const early = this.orphanRaw.get(channel);
      if (early) {
        this.orphanRaw.delete(channel);
        for (const chunk of early) handler(chunk);
      }
    }
    return {
      seq: result.seq,
      terminals: result.terminals ?? [],
      unsubscribe: () => {
        if (channel) this.rawChannels.delete(channel);
      },
    };
  }

  private rawRequest(method: string, params: Json, timeoutMs: number): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child!.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  private onData(chunk: Buffer): void {
    if (!this.framed) {
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
      let idx: number;
      while (!this.framed && (idx = this.buffer.indexOf(0x0a)) >= 0) {
        const line = this.buffer.subarray(0, idx).toString('utf8').trim();
        this.buffer = this.buffer.subarray(idx + 1);
        if (!line) continue;
        this.handleJson(line);
      }
      if (!this.framed) return;
      const rest = this.buffer;
      this.buffer = Buffer.alloc(0);
      if (rest.length) this.feedFrames(rest);
      return;
    }
    this.feedFrames(chunk);
  }

  private feedFrames(chunk: Buffer): void {
    let frames: Frame[];
    try {
      frames = this.decoder.push(chunk);
    } catch (err) {
      this.opts.onLog?.(`framing error: ${String(err)}`);
      return;
    }
    for (const frame of frames) this.handleFrame(frame);
  }

  private handleJson(line: string): void {
    let msg: Json;
    try {
      msg = JSON.parse(line) as Json;
    } catch {
      return;
    }
    const id = typeof msg.id === 'number' ? msg.id : null;
    if (id !== null && this.pending.has(id)) {
      const pending = this.pending.get(id)!;
      clearTimeout(pending.timer);
      this.pending.delete(id);
      if (msg.error) pending.reject(new Error(JSON.stringify(msg.error)));
      else pending.resolve(msg.result);
      if (id === this.helloId) this.framed = true;
      return;
    }
    if (typeof msg.method === 'string') this.emit('notification', msg.method, msg.params ?? {});
  }

  private handleFrame(frame: Frame): void {
    if (process.env.HERNPX_DEBUG) console.error(`[frame] ch=${frame.channel} kind=${frame.kind} len=${frame.payload.length}`);
    if (frame.channel === 0) {
      if (frame.kind === KIND.DATA) this.handleJson(frame.payload.toString('utf8'));
      return;
    }
    const raw = this.rawChannels.get(frame.channel);
    if (raw) {
      if (frame.kind === KIND.DATA) {
        raw(frame.payload);
        this.sendFrame(frame.channel, KIND.CREDIT, uint32(frame.payload.length));
      } else if (frame.kind === KIND.CLOSE) {
        this.rawChannels.delete(frame.channel);
      }
      return;
    }
    const stream = this.streams.get(frame.channel);
    if (!stream) {
      if (frame.kind === KIND.DATA) {
        const early = this.orphanRaw.get(frame.channel) ?? [];
        if (early.length < 64) early.push(frame.payload);
        this.orphanRaw.set(frame.channel, early);
      }
      if (frame.kind !== KIND.CLOSE) {
        const early = this.orphans.get(frame.channel) ?? [];
        if (early.length < 64) early.push(frame);
        this.orphans.set(frame.channel, early);
      }
      return;
    }
    switch (frame.kind) {
      case KIND.DATA:
        stream.pushData(frame.payload);
        this.sendFrame(frame.channel, KIND.CREDIT, uint32(frame.payload.length));
        break;
      case KIND.CLOSE: {
        this.streams.delete(frame.channel);
        let reason: Json | null = null;
        try {
          reason = JSON.parse(frame.payload.toString('utf8') || 'null') as Json | null;
        } catch {
          /* ignore */
        }
        stream.pushClose(reason);
        break;
      }
      default:
        break;
    }
  }

  close(): void {
    this.shutdown(new Error('connection closed'));
    if (this.child) {
      this.child.stdin.end();
      this.child.kill('SIGTERM');
      this.child = null;
    }
  }

  private shutdown(reason: Error): void {
    this.closed = true;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(reason);
      this.pending.delete(id);
    }
    for (const stream of this.streams.values()) {
      stream.pushClose(null);
    }
    this.streams.clear();
  }
}

function uint32(value: number): Buffer {
  const b = Buffer.allocUnsafe(4);
  b.writeUInt32LE(value, 0);
  return b;
}
