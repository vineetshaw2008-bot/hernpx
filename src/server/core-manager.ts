import { EventEmitter } from 'node:events';
import { CoreClient, type TerminalInfo } from '../core/client.ts';
import type { ActivityEvent, TerminalSummary } from '../shared/types.ts';

export type CoreManagerEvents = {
  terminals: (terminals: TerminalSummary[]) => void;
  activity: (event: ActivityEvent) => void;
  status: (status: { connected: boolean; error?: string }) => void;
};

function summarize(t: TerminalInfo): TerminalSummary {
  const finished = t.state === 'finished' || typeof t.finished_ms === 'number';
  return {
    address: t.address,
    name: t.name ?? null,
    title: t.status?.title || (t as unknown as { title?: string }).title || t.name || t.address,
    state: finished ? 'finished' : (t.status?.state ?? 'live'),
    statusState: t.status?.state ?? null,
    statusTitle: t.status?.title ?? null,
    statusMsg: t.status?.msg ?? null,
    cwd: t.cwd,
    agent: (t as unknown as { agent?: string }).agent,
    turn: (t as unknown as { turn?: number }).turn,
    exitCode: t.exit_code ?? null,
    finished,
    createdMs: t.created_ms,
  };
}

export class CoreManager extends EventEmitter {
  client: CoreClient | null = null;
  terminals: TerminalSummary[] = [];
  info = { coreId: '', coreName: '', version: '' };
  private refreshTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private retryDelay = 1000;

  constructor(
    private readonly binary: string,
    private readonly log: (line: string) => void,
  ) {
    super();
  }

  async start(): Promise<void> {
    await this.connectLoop();
  }

  private async connectLoop(): Promise<void> {
    if (this.stopping) return;
    try {
      const client = new CoreClient({ binary: this.binary, onLog: (line) => this.log(line) });
      const hello = await client.connect();
      this.client = client;
      this.info = { coreId: hello.coreId, coreName: hello.coreName, version: hello.version };
      this.retryDelay = 1000;

      const sub = await client.subscribeEvents({});
      this.setTerminals(sub.terminals.map(summarize));
      client.on('event', (params) => this.onCoreEvent(params as Record<string, unknown>));
      client.on('missed', () => void this.refresh());
      client.on('disconnect', (err: Error) => {
        this.client = null;
        this.emit('status', { connected: false, error: err.message });
        this.log(`core disconnected: ${err.message}`);
        setTimeout(() => void this.connectLoop(), this.retryDelay);
        this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
      });
      this.emit('status', { connected: true });
      void this.refresh();
    } catch (err) {
      this.emit('status', { connected: false, error: String(err) });
      this.log(`core connect failed: ${String(err)}`);
      setTimeout(() => void this.connectLoop(), this.retryDelay);
      this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
    }
  }

  private onCoreEvent(params: Record<string, unknown>): void {
    const type = String(params.type ?? 'event');
    const terminal = typeof params.terminal === 'string' ? params.terminal : undefined;
    const data = (params.data ?? {}) as Record<string, unknown>;

    let detail: string | undefined;
    if (type === 'status') {
      const state = typeof data.state === 'string' ? data.state : '';
      const msg = typeof data.msg === 'string' ? data.msg : '';
      detail = [state, msg].filter(Boolean).join(': ');
    } else if (type === 'finished') {
      detail = typeof data.reason === 'string' ? data.reason : undefined;
    } else if (type === 'title') {
      detail = typeof data.title === 'string' ? data.title : undefined;
    }

    const known = this.terminals.find((t) => t.address === terminal);
    this.emit('activity', {
      ts: Date.now(),
      type,
      terminal,
      name: typeof data.name === 'string' ? data.name : known?.name,
      detail,
    } satisfies ActivityEvent);

    if (['created', 'finished', 'removed', 'lost', 'restarted', 'status', 'title', 'labels', 'keep'].includes(type)) {
      this.scheduleRefresh();
    }
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refresh();
    }, 120);
  }

  async refresh(): Promise<void> {
    if (!this.client) return;
    try {
      const list = (await this.client.request('terminal.list', {})) as { terminals: TerminalInfo[] };
      this.setTerminals(list.terminals.map(summarize));
    } catch {
      /* the disconnect handler takes over */
    }
  }

  private setTerminals(next: TerminalSummary[]): void {
    this.terminals = next;
    this.emit('terminals', next);
  }

  async run(opts: { line: string; name?: string; cwd?: string; cols: number; rows: number }): Promise<TerminalSummary> {
    if (!this.client) throw new Error('core is not connected');
    const params: Record<string, unknown> = {
      line: opts.line,
      size: { cols: Math.max(1, opts.cols), rows: Math.max(1, opts.rows) },
    };
    const explicit = opts.name?.trim();
    if (explicit) params.name = explicit;
    else {
      const first = opts.line.trim().split(/\s+/)[0] ?? '';
      const base = first.startsWith('exec')
        ? 'shell'
        : first.replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase().slice(0, 16) || 'term';
      params.name = `${base}-${Math.random().toString(36).slice(2, 6)}`;
    }
    if (opts.cwd) params.cwd = opts.cwd;
    const result = (await this.client.request('terminal.run', params)) as TerminalInfo;
    const summary = summarize(result);
    await this.refresh();
    return summary;
  }

  async kill(address: string): Promise<void> {
    if (!this.client) throw new Error('core is not connected');
    await this.client.request('terminal.kill', { terminal: address });
    await this.refresh();
  }

  async attach(
    address: string,
    cols: number,
    rows: number,
    onData: (chunk: Buffer) => void,
    onClose: (reason: unknown) => void,
  ): Promise<{ close: () => void; resize: (cols: number, rows: number) => void; write: (data: Buffer) => void }> {
    if (!this.client) throw new Error('core is not connected');
    const stream = await this.client.attach(address, { cols, rows, history: 2000 });
    stream.on('data', onData);
    stream.on('close', onClose);
    return {
      close: () => stream.close(),
      resize: (c, r) => stream.resize(c, r),
      write: (data) => stream.write(data),
    };
  }

  stop(): void {
    this.stopping = true;
    this.client?.close();
    this.client = null;
  }
}
