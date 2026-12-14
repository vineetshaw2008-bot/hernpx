import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Tab, Workspace } from '../shared/types.ts';

export const dataDir = () => process.env.HERNPX_DATA_DIR ?? join(homedir(), '.hernpx');

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().slice(0, 8)}`;
}

export function emptyWorkspace(): Workspace {
  const spaceId = newId('sp');
  const tab: Tab = {
    id: newId('tab'),
    spaceId,
    title: 'Welcome',
    panes: [{ id: newId('pane') }],
  };
  return {
    version: 1,
    spaces: [{ id: spaceId, name: 'Home', order: 0 }],
    tabs: [tab],
    lastActiveTabId: tab.id,
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Minimal shape check; the browser is the only writer, but never trust it blindly. */
export function normalizeWorkspace(input: unknown): Workspace | null {
  if (!isObject(input) || input.version !== 1) return null;
  const spaces = Array.isArray(input.spaces) ? input.spaces : null;
  const tabs = Array.isArray(input.tabs) ? input.tabs : null;
  if (!spaces || !tabs) return null;

  const cleanSpaces = spaces
    .filter((s): s is Record<string, unknown> => isObject(s) && typeof s.id === 'string' && typeof s.name === 'string')
    .map((s, i) => ({ id: s.id as string, name: (s.name as string).slice(0, 80), order: typeof s.order === 'number' ? s.order : i }))
    .slice(0, 100);

  const spaceIds = new Set(cleanSpaces.map((s) => s.id));
  const cleanTabs: Tab[] = [];
  for (const raw of tabs.slice(0, 500)) {
    if (!isObject(raw)) continue;
    if (typeof raw.id !== 'string' || typeof raw.spaceId !== 'string' || !spaceIds.has(raw.spaceId)) continue;
    const panes = Array.isArray(raw.panes)
      ? raw.panes
          .filter((p): p is Record<string, unknown> => isObject(p) && typeof p.id === 'string')
          .slice(0, 8)
          .map((p) => {
            const terminal = isObject(p.terminal) && typeof p.terminal.address === 'string'
              ? { coreId: String(p.terminal.coreId ?? ''), address: p.terminal.address as string }
              : undefined;
            return { id: p.id as string, terminal, title: typeof p.title === 'string' ? p.title.slice(0, 120) : undefined };
          })
      : [];
    cleanTabs.push({
      id: raw.id,
      spaceId: raw.spaceId,
      title: typeof raw.title === 'string' ? raw.title.slice(0, 120) : 'Tab',
      panes,
      activePaneId: typeof raw.activePaneId === 'string' ? raw.activePaneId : panes[0]?.id,
    });
  }

  if (!cleanSpaces.length || !cleanTabs.length) return null;
  const lastActiveTabId =
    typeof input.lastActiveTabId === 'string' && cleanTabs.some((t) => t.id === input.lastActiveTabId)
      ? input.lastActiveTabId
      : cleanTabs[0].id;
  return { version: 1, spaces: cleanSpaces, tabs: cleanTabs, lastActiveTabId };
}

export class WorkspaceStore {
  private workspace: Workspace;
  private writeTimer: NodeJS.Timeout | null = null;
  private readonly path = join(dataDir(), 'workspace.json');

  constructor() {
    mkdirSync(dataDir(), { recursive: true });
    let loaded: Workspace | null = null;
    if (existsSync(this.path)) {
      try {
        loaded = normalizeWorkspace(JSON.parse(readFileSync(this.path, 'utf8')));
      } catch {
        loaded = null;
      }
    }
    this.workspace = loaded ?? emptyWorkspace();
    if (!loaded) this.flush();
  }

  get(): Workspace {
    return this.workspace;
  }

  set(next: unknown): Workspace | null {
    const clean = normalizeWorkspace(next);
    if (!clean) return null;
    this.workspace = clean;
    this.schedule();
    return clean;
  }

  private schedule(): void {
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.flush();
    }, 250);
  }

  flush(): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.workspace, null, 2));
    renameSync(tmp, this.path);
  }
}
