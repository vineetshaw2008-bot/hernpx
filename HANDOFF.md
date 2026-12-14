# HANDOFF — hernpx

Last updated: 2026-12-14
Status: **research complete, system flowchart delivered, no product code written yet**. `/root/hernpx` is not a git repo.

Read this whole file before doing anything. It is the source of truth for continuing in a new session.

---

## 1. Mission

Build **hernpx**: a browser-based localhost IDE for Herdr cores, launched with:

```sh
npx hernpx@latest
```

It must:

- Run entirely in the browser at `127.0.0.1`, not as a native/Electron window.
- Serve its own UI and connect to every available Herdr core.
- Manage many coding-agent terminals continuously on low-RAM machines (4–6 GB).
- Track and record backend activity (agent status, terminal lifecycle, sends, exits).
- Follow the architecture of `get-bb/bb` and the user's `npx-Cloudroom` conversion.

It must **not**:

- Wrap the native Herdr App (GPUI/Rust) or reproduce app-only features.
- Be a TUI launcher. The old `herdr-terminal` TUI work was discarded for this reason.
- Claim a total RAM figure that includes agent processes.

Primary architecture references:

- `https://github.com/get-bb/bb` — web UI + server + agents, TypeScript, MIT.
- `https://github.com/vineetshaw2008-bot/npx-Cloudroom` — npx web app + server + daemon, localhost auth URL.
- `https://github.com/herdrdev/herdr-core` — headless core, `hc` CLI/API.
- `https://github.com/herdrdev/herdr-app` — native app; use only to identify app-only features.

---

## 2. Non-negotiable product truths

1. **A browser UI does not cut agent RAM.** Herdr App is native, not Electron. Replacing its window saves maybe 100–300 MB. The 2–3 GB figure is mostly agent processes plus core.
   - Honest target: **UI + Node server + core idle = ~300–400 MB**.
   - Agents are separate processes at 150–500 MB each and are outside our control.
2. **Remote cores are the real scaling path.** Run core + agents on a powerful/remote box; run only the browser on the 4 GB laptop. This is the Cloudroom model.
   - v0 connects to the local core. **Design the server for multiple cores from day one**; remote/SSH cores are v0.1.
3. **Core has no spaces, tabs, or pane layouts.** Core knows terminals, labels, status, machines, docs, and history. The workspace model (spaces → tabs → pane layouts) belongs to our server and must persist.
4. **Core never infers agent status.** Status exists only when a program reports it via OSC 7501 (Program Status Protocol). Do not guess from screen text or agent brand.
5. **Don't duplicate full terminal output.** Record events plus a final screen snapshot per terminal. Core already owns history.
6. **Only visible panes attach live.** Background panes get a snapshot and release their stream. This is the memory strategy.

---

## 3. Verified facts

### Herdr Core

- Version researched/downloaded: **0.1.23**.
- Release manifest: `https://releases.herdr.dev/core/latest.json`.
- Tarball used:
  `https://releases.herdr.dev/core/0.1.23/herdr-core-linux-x86_64.tar.gz`
- SHA-256 verified:
  `c2779a183d8dae5183e08a3492b7fcb24e95d5da26386428365a884a9c02066d`
- The tarball contains a binary named **`herdr-core`**, not `hc`.
  - `herdr-core --version` prints `hc 0.1.23`.
  - The install script installs `~/.local/bin/herdr-core` and symlinks `~/.local/bin/hc` to it.
  - Therefore invoke the binary directly, or create our own `hc` symlink/copy. Do not assume a file named `hc` exists in the archive.
- Local extracted test binary: `/tmp/opencode/hernpx-research/herdr-core` (8.3 MB). `/tmp` may be wiped; re-download if missing.
- Test core started successfully with an isolated HOME:

```sh
export HOME=/tmp/opencode/hc-home
/tmp/opencode/hernpx-research/herdr-core server start
/tmp/opencode/hernpx-research/herdr-core server status --json
```

  It returned a core id and `"version":"0.1.23"`.
- A test core was left running: **PID 67762** (`herdr-core serve`), HOME `/tmp/opencode/hc-home`.
  - Stop it with the same HOME:
    `HOME=/tmp/opencode/hc-home /tmp/opencode/hernpx-research/herdr-core server stop`
  - Do not kill unrelated `herdr-core` processes.

### Core API

- JSON-RPC 2.0, one message per line over the `hc` socket, or over stdio via `hc connect`.
- Use `hello` first. Passing **`framed: true`** switches the connection to framed mode **after the reply**.
- Full schema: `/tmp/opencode/hernpx-research/hc.openrpc.json` (157 KB, 47 methods, OpenRPC + JSON Schema).
  - Regenerate with `hc schema` from a running binary if the file is lost.
- Framed wire format (`crates/herdr-core/src/wire.rs`):

```text
[channel u32 LE][kind u8][len u32 LE][payload]
header = 9 bytes, max payload 16 MiB
```

  Kinds:
  - `0 DATA` — JSON-RPC on channel 0, terminal bytes on attach streams
  - `1 CREDIT` — bytes consumed; stream starts with a 256 KiB window
  - `2 CLOSE`
  - `3 RESIZE` — u16 LE cols, rows
  - `4 FOCUS` — 1 gained, 0 lost
  - `5 FACTS` — JSON display facts (colors, cell size)
  - `6 AUTOMATIC_INPUT` — terminal-generated replies, not human activity
  - `7 SIZE_CONTROL` — u16 cols, rows, flags (bit 0: this viewer leads)
- `terminal.attach` is a raw byte stream both ways. Required params: `cols`, `rows`, `terminal`. Useful params: `history`, `observe`, `resumed`, `size_control`, `resize_notifications`, `display`, `caller`.
- `terminal.send` pastes text and presses Enter; it is **not** a keystroke API. Real typing needs the attach stream. `terminal.keys` handles named keys.
- `events.subscribe` gives a snapshot, then `event` notifications, heartbeat every 15 s, and `missed` + fresh snapshot if slow.

Key methods grouped:

- Handshake/core: `hello`, `server.status`, `server.stop`, `server.restart`, `rpc.discover`
- Terminals: `terminal.run`, `terminal.list`, `terminal.get`, `terminal.keep`, `terminal.label`, `terminal.read`, `terminal.kill`, `terminal.rm`, `terminal.attach`, `terminal.send`, `terminal.wait`, `terminal.keys`, `terminal.interrupt`, `terminal.put*`
- Events/docs: `events.subscribe`, `doc.get`, `doc.set`
- Files/machines: `file.read`, `file.write`, `file.edit`, `machine.add/list/connect/rename/rm/access/block`, `machine.exec`
- Network: `network.status/leave/login.*/invite.*/relays`
- Templates: `templates.list`

- `doc.*` is a small versioned JSON document store (1 MiB max per doc) persisted by core. Optional mirror for workspace, not the primary store.
- Local reference files (may be lost with `/tmp`):
  - `/tmp/opencode/hernpx-research/hc.openrpc.json`
  - `/tmp/opencode/hernpx-research/attach.rs`
  - `/tmp/opencode/hernpx-research/holder_proto.rs`
  - `/tmp/opencode/hernpx-research/core-README.md`
  - `/tmp/opencode/hernpx-research/install.sh`
- Interactive system map: `/root/hernpx/docs/herdr-system-flow.html` (supersedes `docs/architecture-flow.html`).
  - Four lanes: browser, hernpx server, Herdr core, programs/PTYs.
  - Shows the two truths: server owns spaces/tabs/layout/focus; core owns terminals/PTYs/screens/status.
  - Labeled flows: WS snapshot/intents, framed RPC, `events.subscribe`, `doc.get/set` CAS, attach vs snapshot, holder protocol, OSC 7501, `hc` CLI, peer-core relay.
  - Branch: visible pane → attach; hidden pane → snapshot cache.
  - Sticky note: layout sync is a CAS doc, not a runtime.
  - Bottom strip: first-paint sequence and the 300–400 MB idle budget.
  - Static PNG export: `/root/hernpx/docs/herdr-system-flow.png` (1120 px wide).

### Environment

- Linux x64, root user, working dir `/root/hernpx`.
- Node **v24.22.2**, npm **11.21.2**. Target Node 22+.
- `gh` is installed and authenticated (GitHub API used successfully).
- Network to `raw.githubusercontent.com` / GitHub API is **flaky**; timeouts and TLS resets happened. `releases.herdr.dev` worked with `curl -4` and resume.
- Use retries and checksum verification; never trust a partial download.

### Naming / publishing

- npm package `hernpx` was **free** (`npm view hernpx` → E404) on 2026-12-13.
- GitHub repo `vineetshaw2008-bot/hernpx` did **not** exist at that time.
- Nothing has been published or created yet.

---

## 4. Decisions / defaults

These were proposed at the end of the prior session. The user did not object, but also did not explicitly answer. Treat them as defaults; confirm only if a choice is expensive to reverse.

- **v0 scope**: workspace shell first — spaces, tabs, split panes, real terminals, agent status, new/kill, reconnect/restore. Defer mods, custom layouts, themes, git, file editor, mobile, replay.
- **Memory metric**: "~300–400 MB" means UI + server + core idle, excluding agent processes.
- **Remote cores**: localhost only in v0, but multi-core architecture from day one.
- **Tracking**: JSONL event log (created, status, send, exit, machine changes) + final screen snapshot per terminal. No full output video.
- **Stack**: Node 22+, TypeScript, Preact, xterm.js, `ws`, Vite. No native modules, no Electron.
- **Build model**: built web assets ship in the npm package; no build step on install.
- **Package name / bin**: `hernpx`, launched via `npx hernpx@latest`.

Still open:

- License for our repo (bb is MIT; herdr-core is Apache-2.0; our choice).
- Whether/when to create the GitHub repo and publish npm.
- UI visual direction (get-bb/bb-like dark workspace vs. Herdr-like).
- Remote transport in v0.1: SSH (`hc connect`) vs. core network/relay.

---

## 5. Proposed architecture

```text
npx hernpx@latest
  └─ dist/cli.js
       ├─ resolve/download pinned herdr-core (SHA-256, cache in ~/.hernpx/bin)
       ├─ ensure core is running (server start if needed)
       ├─ spawn `herdr-core connect` per core, speak JSON-RPC + framed attach
       ├─ start HTTP + WebSocket server on 127.0.0.1:<random port>
       ├─ print one-time auth URL and open the browser
       └─ persist workspace/events under ~/.hernpx/
```

Server pieces:

- **CoreClient** — owns one `herdr-core connect` child per core. JSON-RPC request map, notification dispatch, framed channel mux, credit accounting, reconnect/backoff.
- **WorkspaceStore** — spaces, tabs, pane layouts, mapping to terminal addresses. Atomic JSON writes to `~/.hernpx/workspace.json`.
- **EventLog** — append-only `~/.hernpx/events.jsonl`; rotation; query API for Activity panel.
- **HTTP/WS server** — static UI, token auth, WebSocket bridge, REST or WS RPC for UI actions.
- **Auth** — random 32-byte token; one-time `?token=` URL sets an HttpOnly cookie; reject non-loopback hosts and bad origins; WS validates same.
- **Static assets** — `dist/web` served by the Node server.

Browser pieces:

- **Preact** app, no router library needed; simple view state.
- **xterm.js** panes, `fit` addon; dispose offscreen instances.
- **Workspace rail**: machines/spaces → tabs → agents, with status dots (working / blocked / done / error / idle / none).
- **Pane grid**: split/close/rename, new agent, kill, reconnect.
- **Attach policy**: only the active tab's visible panes hold attach streams. On switch, release old streams and hydrate new panes from `terminal.read` snapshots before attaching.
- **Reconnect**: on load, `terminal.list` from every core; merge with saved workspace; unknown terminals go to an Inbox; missing terminals become ended placeholders, never silently deleted.

Data shapes (draft):

```ts
type CoreRef = { id: string; name: string };

type Pane = {
  id: string;
  terminal?: { coreId: string; address: string; name?: string };
  cols?: number;
  rows?: number;
};

type Tab = {
  id: string;
  spaceId: string;
  title: string;
  panes: Pane[];       // v0: 1–4 panes, simple split tree later
  activePaneId?: string;
};

type Space = { id: string; name: string; order: number };

type Workspace = {
  version: 1;
  spaces: Space[];
  tabs: Tab[];
  lastActiveTabId?: string;
};
```

Suggested source layout:

```text
/root/hernpx
  package.json          # name hernpx, bin, type module, engines >=22
  tsconfig.json
  vite.config.ts
  src/
    cli.ts              # npx entry
    core/
      binary.ts         # find/verify/download herdr-core
      client.ts         # JSON-RPC + framed protocol
      types.ts
    server/
      index.ts          # HTTP/WS, auth
      workspace.ts
      events.ts
    shared/
      protocol.ts       # UI <-> server messages
  web/
    index.html
    main.tsx
    app.tsx
    components/...
  dist/                 # built cli + bundled web (gitignored except release)
```

Practical note: the core client and framed protocol are the hard part. Build and test them headlessly **before** touching the UI. A Node script that starts a core, creates a terminal, attaches, and prints bytes is the first milestone.

---

## 6. Build plan

### Milestone 0 — scaffold

1. `git init`, add `.gitignore` (node_modules, dist, references, .env).
2. `package.json` with `"name": "hernpx"`, `"type": "module"`, `"bin": {"hernpx": "dist/cli.js"}`, `engines.node >= 22`.
3. Add approved dev/runtime deps: `preact`, `@xterm/xterm`, `@xterm/addon-fit`, `ws`, and dev: `typescript`, `vite`, `@preact/preset-vite`, `esbuild` or `tsup`, `@types/ws`, `@types/node`.
4. Add `GLOSSARY.md` and a short `docs/adr/0001-browser-ui-on-herdr-core.md` capturing the decisions above.

### Milestone 1 — core client proof

- `src/core/binary.ts`: find `herdr-core` or `hc`; if absent, download from manifest, verify SHA-256, cache under `~/.hernpx/bin`, chmod +x.
- `src/core/client.ts`: spawn `herdr-core connect`; send `hello {framed:true}`; parse framed messages; request `terminal.run --bg`, `terminal.list`, `terminal.attach`, relay DATA/CREDIT.
- Standalone test script: create a terminal that prints `hello` and sleeps, attach, print output, send a keystroke, kill it.

### Milestone 2 — server + auth

- HTTP server on `127.0.0.1:0` (random port).
- Token URL, cookie, WS auth, loopback/origin checks.
- Workspace persistence + event log.
- API: list cores/terminals, create/kill/label, attach stream, workspace CRUD.

### Milestone 3 — UI shell

- Preact layout: left rail, tab strip, pane grid.
- Real xterm.js attach for the active pane; snapshot for the rest.
- Agent status from core facts; Activity panel from event log.
- Reconnect/restore on reload.

### Milestone 4 — npx packaging

- Build CLI + web into `dist/`.
- `npm pack` smoke test in a clean dir; `npx ./hernpx-*.tgz`.
- Verify `npx hernpx@latest` flow after publish (not before).
- Add README with screenshots, requirements, security notes.

### Acceptance tests

1. `node dist/cli.js --no-open` prints a localhost URL; unauthenticated request → 401; token URL → UI.
2. Create a space/tab, run `sh -c 'printf hello; sleep 300'`, see output in xterm, type into it, kill it.
3. Restart the server process: live core terminals still listed; workspace and tab layout restored.
4. Two browser tabs work without corrupting workspace/events.
5. Idle RSS of server + core measured and documented (target 300–400 MB).
6. `npm pack` contains built web assets and no secrets; install runs without compiling.

---

## 7. Pitfalls / do not repeat

- Do **not** rebuild the old TUI launcher. The target is App + Core in a browser.
- Do **not** try to reuse `herdr-app` UI code; it is GPUI/Rust and has no browser client.
- Do **not** invoke `hc` assuming the downloaded file is named `hc`. The tarball binary is `herdr-core`.
- Some Linux window managers ship an unrelated `hc` command. Verify `--version` output before trusting it; prefer our pinned cached binary.
- Do **not** add native Node modules (`node-pty`, `better-sqlite3`, etc.). They break npx portability.
- Do **not** persist full terminal output; core owns history.
- Do **not** run agents through shell scripts from this session; Cloudroom cannot see them.
- Network is unreliable: retry, resume, verify checksums. GitHub raw may timeout even when releases work.
- `/tmp` is ephemeral. Copy research artifacts into the repo (`references/` is gitignored) or re-fetch.
- No code exists yet. Do not look for an existing scaffold.

---

## 8. Exact next actions for a new session

0. The system flowchart is finished at `/root/hernpx/docs/herdr-system-flow.html`; use it as the implementation map. Do not rebuild it.
1. Read this file.
2. Verify `/root/hernpx` state:

```sh
ls -la /root/hernpx
node -v
```

3. Verify research artifacts; if missing, re-download with retries:

```sh
mkdir -p /tmp/opencode/hernpx-research
cd /tmp/opencode/hernpx-research
curl -4 -fL --retry 6 --retry-all-errors --continue-at - \
  https://releases.herdr.dev/core/0.1.23/herdr-core-linux-x86_64.tar.gz -o core.tgz
echo "c2779a183d8dae5183e08a3492b7fcb24e95d5da26386428365a884a9c02066d  core.tgz" | sha256sum -c -
tar -xzf core.tgz
./herdr-core --version   # hc 0.1.23
```

4. Stop the stale test core if it is still running (only if PID 67762 still matches):

```sh
HOME=/tmp/opencode/hc-home /tmp/opencode/hernpx-research/herdr-core server stop
```

5. Scaffold the package and implement Milestone 1 (core client proof) before UI work.
6. Ask the user only for genuine decisions: license, publish timing, visual direction. Do not re-litigate the stack or the browser-vs-native decision.

Resume prompt for the user:

```text
Read /root/hernpx/HANDOFF.md and continue building hernpx. Start with the core client proof and scaffold. Ask me only if a decision is genuinely open.
```

---

## 9. Useful links

- Product: https://herdr.dev/
- Core repo: https://github.com/herdrdev/herdr-core
- Core README: https://raw.githubusercontent.com/herdrdev/herdr-core/master/README.md
- Core API docs: https://github.com/herdrdev/herdr-core/blob/master/schema/README.md
- Core schema: https://github.com/herdrdev/herdr-core/blob/master/schema/hc.openrpc.json
- App repo (reference only): https://github.com/herdrdev/herdr-app
- Architecture reference: https://github.com/get-bb/bb
- npx reference: https://github.com/vineetshaw2008-bot/npx-Cloudroom
- Core release manifest: https://releases.herdr.dev/core/latest.json
