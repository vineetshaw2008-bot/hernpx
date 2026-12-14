import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  ActivityEvent,
  AuthInfo,
  Pane,
  ServerMessage,
  Space,
  Tab,
  TerminalSummary,
  Workspace,
} from '../src/shared/types.ts';
import { TerminalPane } from './components/TerminalPane.tsx';
import { newId, shortPath, statusTone } from './lib.ts';

type Conn = 'connecting' | 'online' | 'offline';

const AGENTS = [
  { label: 'Shell', cmd: 'exec "${SHELL:-/bin/sh}"' },
  { label: 'claude', cmd: 'claude' },
  { label: 'codex', cmd: 'codex' },
  { label: 'pi', cmd: 'pi' },
];

export function App() {
  const [conn, setConn] = useState<Conn>('connecting');
  const [generation, setGeneration] = useState(0);
  const [core, setCore] = useState<AuthInfo | null>(null);
  const [terminals, setTerminals] = useState<TerminalSummary[]>([]);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [activity, setActivity] = useState<ActivityEvent[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | undefined>();
  const [activeSpaceId, setActiveSpaceId] = useState<string | undefined>();
  const [showActivity, setShowActivity] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const retryRef = useRef<number | undefined>();
  const handlersRef = useRef(new Map<string, (msg: ServerMessage) => void>());
  const toastTimer = useRef<number | undefined>();

  const notify = useCallback((message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 5000);
  }, []);

  const send = useCallback((msg: unknown) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }, []);

  const register = useCallback((paneId: string, handler: (msg: ServerMessage) => void) => {
    handlersRef.current.set(paneId, handler);
    return () => {
      if (handlersRef.current.get(paneId) === handler) handlersRef.current.delete(paneId);
    };
  }, []);

  useEffect(() => {
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      setConn('connecting');
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        setConn('online');
        setGeneration((g) => g + 1);
      };

      ws.onmessage = (ev) => {
        let msg: ServerMessage;
        try {
          msg = JSON.parse(String(ev.data)) as ServerMessage;
        } catch {
          return;
        }
        switch (msg.type) {
          case 'ready':
            setCore(msg.core);
            setTerminals(msg.terminals);
            setActivity(msg.activity);
            setWorkspace(msg.workspace);
            setActiveTabId((current) => {
              if (current && msg.workspace.tabs.some((t) => t.id === current)) return current;
              return msg.workspace.lastActiveTabId ?? msg.workspace.tabs[0]?.id;
            });
            setActiveSpaceId((current) => {
              if (current && msg.workspace.spaces.some((s) => s.id === current)) return current;
              const tab = msg.workspace.tabs.find((t) => t.id === msg.workspace.lastActiveTabId) ?? msg.workspace.tabs[0];
              return tab?.spaceId ?? msg.workspace.spaces[0]?.id;
            });
            break;
          case 'terminals':
            setTerminals(msg.terminals);
            break;
          case 'workspace':
            setWorkspace(msg.workspace);
            break;
          case 'output':
          case 'exit': {
            handlersRef.current.get(msg.paneId)?.(msg);
            break;
          }
          case 'ran': {
            setWorkspace((prev) => {
              if (!prev) return prev;
              const next = cloneWorkspace(prev);
              for (const tab of next.tabs) {
                const pane = tab.panes.find((p) => p.id === msg.paneId);
                if (pane) {
                  pane.terminal = { coreId: core?.coreId ?? '', address: msg.terminal.address };
                  pane.title = msg.terminal.name ?? undefined;
                  if (tab.title === 'Welcome' || tab.title === 'Terminal') tab.title = msg.terminal.name ?? tab.title;
                  next.lastActiveTabId = tab.id;
                }
              }
              queueSave(next);
              return next;
            });
            break;
          }
          case 'activity':
            setActivity((prev) => [msg.event, ...prev].slice(0, 300));
            break;
          case 'error':
            notify(msg.message);
            break;
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        setConn('offline');
        window.clearTimeout(retryRef.current);
        retryRef.current = window.setTimeout(connect, 1500);
      };

      ws.onerror = () => ws.close();
    };

    connect();
    return () => {
      disposed = true;
      window.clearTimeout(retryRef.current);
      wsRef.current?.close();
    };
  }, []);

  const saveTimer = useRef<number | undefined>();
  const pendingSave = useRef<Workspace | null>(null);
  const queueSave = (next: Workspace) => {
    pendingSave.current = next;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      if (pendingSave.current) send({ type: 'save-workspace', workspace: pendingSave.current });
    }, 250);
  };

  const mutate = useCallback(
    (fn: (ws: Workspace) => void) => {
      setWorkspace((prev) => {
        if (!prev) return prev;
        const next = cloneWorkspace(prev);
        fn(next);
        queueSave(next);
        return next;
      });
    },
    [send],
  );

  const activeTab = useMemo(() => {
    if (!workspace) return null;
    return workspace.tabs.find((t) => t.id === activeTabId) ?? workspace.tabs[0] ?? null;
  }, [workspace, activeTabId]);

  const activeSpace = useMemo(() => {
    if (!workspace) return null;
    return workspace.spaces.find((s) => s.id === activeSpaceId) ?? workspace.spaces.find((s) => s.id === activeTab?.spaceId) ?? null;
  }, [workspace, activeSpaceId, activeTab]);

  const tabsInSpace = useMemo(
    () => (workspace && activeSpace ? workspace.tabs.filter((t) => t.spaceId === activeSpace.id) : []),
    [workspace, activeSpace],
  );

  const terminalByAddress = useMemo(() => {
    const map = new Map<string, TerminalSummary>();
    for (const t of terminals) map.set(t.address, t);
    return map;
  }, [terminals]);

  const assigned = useMemo(() => {
    const set = new Set<string>();
    for (const tab of workspace?.tabs ?? []) {
      for (const pane of tab.panes) if (pane.terminal) set.add(pane.terminal.address);
    }
    return set;
  }, [workspace]);

  const unassigned = terminals.filter((t) => !assigned.has(t.address));

  const selectSpace = (space: Space) => {
    setActiveSpaceId(space.id);
    const first = workspace?.tabs.find((t) => t.spaceId === space.id);
    if (first) setActiveTabId(first.id);
    else createTab(space.id);
  };

  const selectTab = (tab: Tab) => {
    setActiveTabId(tab.id);
    setActiveSpaceId(tab.spaceId);
    if (workspace) {
      const next = { ...workspace, lastActiveTabId: tab.id };
      setWorkspace(next);
      queueSave(next);
    }
  };

  const createTab = (spaceId?: string) => {
    const space = spaceId ?? activeSpace?.id ?? workspace?.spaces[0]?.id;
    if (!space) return;
    const tab: Tab = { id: newId('tab'), spaceId: space, title: 'Terminal', panes: [{ id: newId('pane') }] };
    mutate((w) => {
      w.tabs.push(tab);
      w.lastActiveTabId = tab.id;
    });
    setActiveTabId(tab.id);
    setActiveSpaceId(space);
  };

  const createSpace = () => {
    const space: Space = { id: newId('sp'), name: `Space ${(workspace?.spaces.length ?? 0) + 1}`, order: workspace?.spaces.length ?? 0 };
    const tab: Tab = { id: newId('tab'), spaceId: space.id, title: 'Terminal', panes: [{ id: newId('pane') }] };
    mutate((w) => {
      w.spaces.push(space);
      w.tabs.push(tab);
      w.lastActiveTabId = tab.id;
    });
    setActiveSpaceId(space.id);
    setActiveTabId(tab.id);
  };

  const closeTab = (tab: Tab) => {
    if (!workspace) return;
    mutate((w) => {
      w.tabs = w.tabs.filter((t) => t.id !== tab.id);
      if (!w.tabs.some((t) => t.spaceId === tab.spaceId)) {
        const fresh: Tab = { id: newId('tab'), spaceId: tab.spaceId, title: 'Terminal', panes: [{ id: newId('pane') }] };
        w.tabs.push(fresh);
        w.lastActiveTabId = fresh.id;
        setActiveTabId(fresh.id);
      } else if (w.lastActiveTabId === tab.id) {
        const next = w.tabs.find((t) => t.spaceId === tab.spaceId)!;
        w.lastActiveTabId = next.id;
        setActiveTabId(next.id);
      }
    });
  };

  const addPane = () => {
    if (!activeTab) return;
    const pane: Pane = { id: newId('pane') };
    mutate((w) => {
      const tab = w.tabs.find((t) => t.id === activeTab.id);
      if (tab && tab.panes.length < 4) tab.panes.push(pane);
    });
  };

  const closePane = (paneId: string) => {
    if (!activeTab) return;
    mutate((w) => {
      const tab = w.tabs.find((t) => t.id === activeTab.id);
      if (!tab) return;
      tab.panes = tab.panes.filter((p) => p.id !== paneId);
      if (tab.panes.length === 0) tab.panes.push({ id: newId('pane') });
      if (tab.activePaneId === paneId) tab.activePaneId = tab.panes[0]?.id;
    });
  };

  const runInPane = (paneId: string, line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    send({ type: 'run', paneId, line: trimmed, cols: 100, rows: 30 });
  };

  const killPane = (paneId: string, terminalAddress: string) => {
    send({ type: 'kill', terminal: terminalAddress });
    closePane(paneId);
  };

  const assignTerminal = (address: string) => {
    if (!activeTab) return;
    const empty = activeTab.panes.find((p) => !p.terminal);
    if (empty) {
      mutate((w) => {
        for (const tab of w.tabs) for (const pane of tab.panes) if (pane.id === empty.id) pane.terminal = { coreId: core?.coreId ?? '', address };
      });
    } else if (activeTab.panes.length < 4) {
      const pane: Pane = { id: newId('pane'), terminal: { coreId: core?.coreId ?? '', address } };
      mutate((w) => {
        w.tabs.find((t) => t.id === activeTab.id)?.panes.push(pane);
      });
    } else {
      notify('This tab already has 4 panes. Open a new tab first.');
    }
  };

  const renameTab = (tab: Tab) => {
    const name = window.prompt('Tab name', tab.title);
    if (!name) return;
    mutate((w) => {
      const target = w.tabs.find((t) => t.id === tab.id);
      if (target) target.title = name.slice(0, 80);
    });
  };

  return (
    <div class="app">
      <aside class="rail">
        <div class="brand">
          <span class="brand-mark">h</span>
          <span class="brand-name">hernpx</span>
          <span class="brand-version">0.0.1</span>
        </div>

        <div class="rail-scroll">
          <div class="rail-label">
            Spaces
            <button class="mini" title="New space" onClick={createSpace}>
              +
            </button>
          </div>
          {workspace?.spaces
            .slice()
            .sort((a, b) => a.order - b.order)
            .map((space) => (
              <button
                key={space.id}
                class={`space-row ${activeSpace?.id === space.id ? 'active' : ''}`}
                onClick={() => selectSpace(space)}
              >
                <span class="space-glyph">◍</span>
                <span class="space-name">{space.name}</span>
                <span class="count">{workspace.tabs.filter((t) => t.spaceId === space.id).length}</span>
              </button>
            ))}

          <div class="rail-label">
            Core terminals
            <span class="count">{terminals.length}</span>
          </div>
          {terminals.length === 0 && <div class="rail-empty">No terminals yet.</div>}
          {terminals.map((t) => (
            <button key={t.address} class="term-row" onClick={() => assignTerminal(t.address)} title="Open in the active tab">
              <span class={`dot ${statusTone(t.finished ? 'finished' : t.statusState ?? t.state)}`} />
              <span class="term-main">
                <span class="term-name">{t.name ?? t.address}</span>
                <span class="term-sub">
                  {t.address} · {t.statusState ?? t.state}
                  {t.cwd ? ` · ${shortPath(t.cwd)}` : ''}
                </span>
              </span>
            </button>
          ))}

          {unassigned.length > 0 && (
            <div class="rail-hint">{unassigned.length} terminal{unassigned.length === 1 ? '' : 's'} not in a tab. Click one to open it.</div>
          )}
        </div>

        <div class="rail-foot">
          <span class={`dot ${conn === 'online' ? 'live' : conn === 'connecting' ? 'working' : 'error'}`} />
          <span>{conn === 'online' ? `core ${core?.version ?? ''}` : conn}</span>
          <span class="rail-core-id">{core?.coreId?.slice(0, 8)}</span>
        </div>
      </aside>

      <main class="main">
        <div class="tabstrip">
          {tabsInSpace.map((tab) => (
            <button
              key={tab.id}
              class={`tab ${activeTab?.id === tab.id ? 'active' : ''}`}
              onClick={() => selectTab(tab)}
              onDblClick={() => renameTab(tab)}
            >
              <span class="tab-title">{tab.title}</span>
              <span
                class="tab-close"
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(tab);
                }}
              >
                ×
              </span>
            </button>
          ))}
          <button class="tab-new" onClick={() => createTab()} title="New tab">
            +
          </button>
          <div class="tabstrip-spacer" />
          <button class="ghost" onClick={addPane} disabled={!activeTab || activeTab.panes.length >= 4} title="Split pane">
            Split
          </button>
          <button class={`ghost ${showActivity ? 'on' : ''}`} onClick={() => setShowActivity((v) => !v)}>
            Activity
          </button>
        </div>

        <div class="panes">
          {activeTab?.panes.map((pane) => {
            const term = pane.terminal ? terminalByAddress.get(pane.terminal.address) : undefined;
            return (
              <section class="pane" key={pane.id}>
                <header class="pane-head">
                  <span class={`dot ${statusTone(term?.finished ? 'finished' : term?.statusState ?? term?.state)}`} />
                  <span class="pane-title">
                    {term ? (term.statusTitle || term.name || pane.terminal?.address) : 'new terminal'}
                  </span>
                  <span class="pane-meta">
                    {pane.terminal?.address}
                    {term?.statusState ? ` · ${term.statusState}` : ''}
                  </span>
                  <span class="pane-actions">
                    {pane.terminal && (
                      <button class="mini danger" title="Kill terminal" onClick={() => killPane(pane.id, pane.terminal!.address)}>
                        Kill
                      </button>
                    )}
                    <button class="mini" title="Close pane" onClick={() => closePane(pane.id)}>
                      ×
                    </button>
                  </span>
                </header>
                <div class="pane-body">
                  {pane.terminal ? (
                    <TerminalPane
                      key={pane.terminal.address}
                      paneId={pane.id}
                      terminal={pane.terminal.address}
                      connected={conn === 'online'}
                      generation={generation}
                      send={send}
                      register={register}
                    />
                  ) : (
                    <Launcher onRun={(line) => runInPane(pane.id, line)} />
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </main>

      {showActivity && (
        <aside class="activity">
          <div class="activity-head">
            <span>Activity</span>
            <button class="mini" onClick={() => setShowActivity(false)}>
              ×
            </button>
          </div>
          <div class="activity-list">
            {activity.length === 0 && <div class="rail-empty">Nothing has happened yet.</div>}
            {activity.map((event, i) => (
              <div class="activity-row" key={`${event.ts}-${i}`}>
                <span class={`dot ${activityTone(event)}`} />
                <div class="activity-main">
                  <div class="activity-title">
                    {event.name || event.terminal || 'core'} <span class="activity-type">{event.type}</span>
                  </div>
                  <div class="activity-sub">
                    {new Date(event.ts).toLocaleTimeString()} {event.detail ? `· ${event.detail}` : ''}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </aside>
      )}

      {toast && <div class="toast">{toast}</div>}
      {conn === 'offline' && <div class="offline-banner">Reconnecting to hernpx…</div>}
    </div>
  );
}

function Launcher({ onRun }: { onRun: (line: string) => void }) {
  const [value, setValue] = useState('exec "${SHELL:-/bin/sh}"');
  const submit = (e: Event) => {
    e.preventDefault();
    onRun(value);
  };
  return (
    <div class="launcher">
      <div class="launcher-title">Start a program</div>
      <div class="launcher-sub">It runs in a new Herdr terminal on this core and keeps running after you close the tab.</div>
      <form class="launcher-form" onSubmit={submit}>
        <span class="prompt">$</span>
        <input
          class="launcher-input"
          value={value}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          spellcheck={false}
          autofocus
        />
        <button class="primary" type="submit">
          Run
        </button>
      </form>
      <div class="presets">
        {AGENTS.map((agent) => (
          <button key={agent.label} class="preset" onClick={() => setValue(agent.cmd)}>
            {agent.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function activityTone(event: ActivityEvent): string {
  if (event.type === 'status') {
    if (event.detail?.startsWith('working')) return 'working';
    if (event.detail?.startsWith('blocked')) return 'blocked';
    if (event.detail?.startsWith('error')) return 'error';
    if (event.detail?.startsWith('done')) return 'done';
    return 'live';
  }
  if (event.type === 'created') return 'live';
  if (event.type === 'finished' || event.type === 'removed') return 'finished';
  if (event.type === 'lost') return 'error';
  return 'idle';
}

function cloneWorkspace(ws: Workspace): Workspace {
  return {
    ...ws,
    spaces: ws.spaces.map((s) => ({ ...s })),
    tabs: ws.tabs.map((t) => ({ ...t, panes: t.panes.map((p) => ({ ...p, terminal: p.terminal ? { ...p.terminal } : undefined })) })),
  };
}
