export type CoreRef = {
  id: string;
  name: string;
  /** Reserved for v0.1 remote cores. */
  url?: string;
};

export type Pane = {
  id: string;
  terminal?: { coreId: string; address: string };
  title?: string;
};

export type Tab = {
  id: string;
  spaceId: string;
  title: string;
  panes: Pane[];
  activePaneId?: string;
};

export type Space = {
  id: string;
  name: string;
  order: number;
};

export type Workspace = {
  version: 1;
  spaces: Space[];
  tabs: Tab[];
  lastActiveTabId?: string;
};

export type TerminalSummary = {
  address: string;
  name: string | null;
  title: string;
  state: 'live' | 'working' | 'blocked' | 'done' | 'error' | 'finished' | string;
  statusState?: string | null;
  statusTitle?: string | null;
  statusMsg?: string | null;
  cwd?: string;
  agent?: string;
  turn?: number;
  exitCode?: number | null;
  finished?: boolean;
  createdMs?: number;
};

export type ActivityEvent = {
  ts: number;
  type: string;
  terminal?: string;
  name?: string | null;
  detail?: string;
};

export type AuthInfo = { coreId: string; coreName: string; version: string };

// Browser -> server
export type ClientMessage =
  | { type: 'attach'; paneId: string; terminal: string; cols: number; rows: number; history?: number }
  | { type: 'detach'; paneId: string }
  | { type: 'input'; paneId: string; data: string }
  | { type: 'resize'; paneId: string; cols: number; rows: number }
  | { type: 'run'; paneId: string; line: string; name?: string; cwd?: string; cols: number; rows: number }
  | { type: 'kill'; terminal: string }
  | { type: 'save-workspace'; workspace: Workspace };

// Server -> browser
export type ServerMessage =
  | {
      type: 'ready';
      core: AuthInfo;
      terminals: TerminalSummary[];
      workspace: Workspace;
      activity: ActivityEvent[];
    }
  | { type: 'terminals'; terminals: TerminalSummary[] }
  | { type: 'workspace'; workspace: Workspace }
  | { type: 'output'; paneId: string; data: string }
  | { type: 'exit'; paneId: string; reason: unknown }
  | { type: 'ran'; paneId: string; terminal: TerminalSummary }
  | { type: 'activity'; event: ActivityEvent }
  | { type: 'error'; message: string; paneId?: string };
