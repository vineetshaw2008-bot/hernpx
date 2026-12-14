import { appendFileSync, mkdirSync, readFileSync, existsSync, statSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './workspace.ts';
import type { ActivityEvent } from '../shared/types.ts';

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_MEMORY = 300;

export class EventLog {
  private readonly path = join(dataDir(), 'events.jsonl');
  private recent: ActivityEvent[] = [];

  constructor() {
    mkdirSync(dataDir(), { recursive: true });
    this.loadTail();
  }

  private loadTail(): void {
    if (!existsSync(this.path)) return;
    try {
      const text = readFileSync(this.path, 'utf8');
      const lines = text.trim().split('\n').slice(-MAX_MEMORY);
      this.recent = lines
        .map((line) => {
          try {
            return JSON.parse(line) as ActivityEvent;
          } catch {
            return null;
          }
        })
        .filter((e): e is ActivityEvent => e !== null && typeof e.ts === 'number');
    } catch {
      this.recent = [];
    }
  }

  append(event: Omit<ActivityEvent, 'ts'>): ActivityEvent {
    const full: ActivityEvent = { ...event, ts: Date.now() };
    this.recent.push(full);
    if (this.recent.length > MAX_MEMORY) this.recent = this.recent.slice(-MAX_MEMORY);
    try {
      if (existsSync(this.path) && statSync(this.path).size > MAX_BYTES) {
        renameSync(this.path, `${this.path}.1`);
      }
      appendFileSync(this.path, `${JSON.stringify(full)}\n`);
    } catch {
      /* logging must never break the app */
    }
    return full;
  }

  list(): ActivityEvent[] {
    return this.recent;
  }
}
