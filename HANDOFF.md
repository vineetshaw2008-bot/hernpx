# HANDOFF — hernpx

Last updated: 2026-12-14
Status: **v0 implemented and smoke-tested. Not published.** Local git repo with one commit.

Read this file first. It supersedes the earlier research handoff; the verified
Herdr facts below are still current.

---

## 1. What exists

Working `npx`-style package:

```sh
npx hernpx@latest        # once published
node dist/cli.js         # from this checkout
```

Flow: resolve/download `herdr-core` → start loopback HTTP/WS server → print
token URL → open browser → connect to core → workspace UI.

Implemented files:

```text
src/cli.ts               args, token, banner, browser open, shutdown
src/core/binary.ts       env/cache/PATH resolution, manifest download, SHA-256
src/core/framed.ts       [channel u32][kind u8][len u32][payload]
src/core/client.ts       hello -> framed RPC, attach streams, events channel
src/server/index.ts      HTTP, static, auth, WS bridge
src/server/core-manager.ts  connect/retry, terminal list, run/kill/attach
src/server/workspace.ts  ~/.hernpx/workspace.json, atomic writes
src/server/events.ts     ~/.hernpx/events.jsonl, 8 MB rotation, 300 in memory
src/shared/types.ts      UI <-> server protocol
web/                     Preact + xterm.js UI
docs/                    architecture flow, ADR, screenshots
```

Run locally:

```sh
npm install
npm run build
node dist/cli.js --no-open --port 4710
# or HERNPX_CORE_BIN=/path/to/herdr-core node dist/cli.js
```

Data: `~/.hernpx/workspace.json`, `~/.hernpx/events.jsonl`,
`~/.hernpx/bin/herdr-core` (pinned cache). Override with `HERNPX_DATA_DIR`.

## 2. Verified behavior

Tested on Linux x64, Node 24.22.2, core 0.1.23:

- Fresh-HOME download of `herdr-core-linux-x86_64.tar.gz`, checksum verified,
  cached, `hc 0.1.23`.
- Core download uses `node:https` with `family: 4`; plain `fetch` timed out on
  this network (IPv6 first). Do not switch it back to fetch.
- `terminal.run` + `terminal.attach` + typed input + output: verified through
  the WS bridge (`echo herdr-workspace-ok` echoed in xterm).
- Token URL sets HttpOnly cookie; `/` returns 401 without it; `/healthz` is
  open for checks.
- `npm pack` → install tgz in a clean dir → binary starts, downloads core,
  connects, serves UI. Package ~110 KB, 22 files.
- Screenshots: `docs/ui-empty.png`, `docs/ui-terminal.png`,
  `docs/ui-activity.png` (Playwright, no console errors).

Key protocol fact discovered: `terminal.attach` `observe: true` is **read-only**
— no input, no resize, and does not send replacement paint. Interactive panes
must use `observe: false` (the default in `CoreClient.attach`). This caused the
first "typing does nothing" bug.

Second bug worth remembering: initial attach paint can arrive in the same read
as the attach reply, before the `AttachStream` has listeners. `AttachStream`
buffers data/close until listeners exist. Do not remove that buffering.

## 3. Core API facts (still valid)

- Binary in the tarball is `herdr-core`; `--version` prints `hc 0.1.23`.
- `herdr-core connect` speaks JSON lines, then framed mode after
  `hello {framed:true}`. Reply is a plain line; everything after is framed.
- Framed kinds: DATA 0, CREDIT 1, CLOSE 2, RESIZE 3, FOCUS 4, FACTS 5,
  AUTOMATIC_INPUT 6, SIZE_CONTROL 7. Header 9 bytes; max payload 16 MiB.
- `events.subscribe` returns `{channel, seq, terminals}`. Events are JSON lines
  on that channel: `{method:"event", params:{seq, terminal, type, data}}`.
  Types include created, finished, removed, lost, restarted, keep, status,
  title, labels, size, doc, foreground.
- `terminal.run` params: `argv` or `line`, `name` (unique among live terminals),
  `cwd`, `size {cols,rows}`, `keep`, `labels`, `timeout`, `wait`.
- `terminal.attach` channel is bidirectional: DATA input, CREDIT consumption,
  RESIZE cells. `history` gives scrollback before the screen.
- `terminal.read {terminal, lines}` → text snapshot.
- `doc.*` is a small versioned JSON doc store (1 MiB), optional workspace mirror.
- Schema: `/tmp/opencode/hernpx-research/hc.openrpc.json` (ephemeral). Fetch
  from the core repo `schema/hc.openrpc.json` or run `hc schema`.
- Core socket is per user/machine, not per HOME. Isolated HOME does not isolate
  the core; kill test terminals with `herdr-core kill <addr>`.

## 4. Architecture decisions

See `docs/adr/0001-browser-ui-on-herdr-core.md`. Summary:

- Browser client, not native app wrapper.
- Server owns spaces/tabs/panes; core owns terminals/history/status.
- Interactive attach uses `observe:false`; hidden tabs detach and rehydrate from
  `history`.
- Events + workspace persistence; never full terminal output.
- Multi-core is a server-level design; v0 connects to the local core.
- No native Node modules.

Memory truth: ~300–400 MB for UI + server + idle core, **excluding agents**
(150–500 MB each). Do not claim otherwise.

## 5. Packaging / launch state

- Package name `hernpx` is still free on npm (`npm view hernpx` → 404).
- GitHub repo `vineetshaw2008-bot/hernpx` does **not** exist yet.
- `npm whoami` → not logged in. **Publishing is blocked on the user running
  `npm login` (or providing a token via the secrets flow).**
- `gh` is authenticated as `vineetshaw2008-bot`.
- `npm pack` works; `prepack` builds server + web. Tarball has no secrets.
- `dist/` is gitignored; the tarball is built by `prepack`.

Launch steps once unblocked:

```sh
gh repo create vineetshaw2008-bot/hernpx --public --source=. --push
npm publish --access public
npx hernpx@latest
```

## 6. Next work (v0.1)

1. Multiple cores + remote over SSH (`hc connect` through a pipe); server API
   already keys panes by `{coreId, address}`.
2. Pane resize/drag and better split layout (current max 4 equal panes).
3. Auto tab titles from terminal name/status; rename panes.
4. Reconnect UX: per-core state, terminal-missing placeholders.
5. Workspace `doc.*` mirror as backup (optional; JSON file is primary).
6. Windows: core download is zip; current binary resolver throws. Add unzip or
   document `HERNPX_CORE_BIN`.
7. Tests: a scripted WS smoke test (the ad-hoc scripts used during build were
   in `/tmp`, not committed).

## 7. Known gaps

- Only the local core; no machine list UI.
- No file editor/git view/mobile layout/themes.
- `terminal.run` from the launcher uses 100×30, then attach resizes. Fine for
  v0; passing the real pane size would avoid a repaint.
- Terminal names are not auto-assigned; core shows `t12` when unnamed.
- No CI.

## 8. Pitfalls

- `observe:true` is not a normal viewer. It cannot type or resize.
- Do not drop early attach frames; buffer until listeners.
- `fetch` to `releases.herdr.dev` times out here; use `https.get(..., {family:4})`.
- Do not assume the tarball contains `hc`; it contains `herdr-core`.
- Some systems ship an unrelated `hc`; only trust `--version` starting `hc x.y.z`.
- Do not persist full terminal output; core owns history.
- Token is per run unless `HERNPX_TOKEN` is set; open tabs need `/auth` again
  after restart.
- Keep the core running when stopping the server; only kill test terminals you
  created.
