# hernpx

A browser workspace for [Herdr](https://herdr.dev/) cores.

```sh
npx hernpx@latest
```

It downloads a pinned `herdr-core`, starts a localhost server, and opens a workspace in your browser: spaces, tabs, split panes, real terminals, agent status, and an activity log. Terminals keep running in the core after you close the tab.

![hernpx running a shell](docs/ui-terminal.png)

## Why

Herdr Core is a headless terminal/agent runtime. Herdr App is its native GPUI client. `hernpx` is a third client that runs anywhere a browser does — including a 4 GB laptop, a remote box over SSH, or a headless server.

It is **not** a port of the native app, and it does not try to be. The core owns terminals, PTYs, screens, history, and agent status. `hernpx` owns the workspace model (spaces → tabs → panes) and drives the core over its JSON-RPC socket.

## What works in v0

- Connect to the local Herdr core (starts it if needed).
- Spaces, tabs, and 1–4 split panes per tab.
- Real xterm.js terminals over the core's framed attach protocol.
- Run a shell or any command (`claude`, `codex`, `pi`, custom) in a pane.
- Type into the terminal; resize follows the pane.
- Agent status dots from OSC 7501 program status (never guessed from screen text).
- Kill a terminal, close a pane, reassign orphaned core terminals to a tab.
- Activity log: created / status / finished / removed and other core facts, persisted as JSONL.
- Workspace persistence under `~/.hernpx/`.
- Token auth, HttpOnly cookie, loopback-only bind, origin checks.

![Activity panel](docs/ui-activity.png)

## Requirements

- Node.js 22 or newer.
- Linux x86_64/aarch64 or macOS x86_64/arm64. Windows is not wired up yet for automatic core download (install the core yourself and set `HERNPX_CORE_BIN`).
- A terminal that can reach `127.0.0.1`.

## Usage

```sh
npx hernpx@latest          # default port 4700, opens a browser
npx hernpx@latest -p 0     # pick a free port
npx hernpx@latest --no-open
```

Options:

| Flag | Meaning |
| --- | --- |
| `-p, --port <n>` | Listen port. `0` picks a free one. Default `4700`. |
| `--no-open` | Don't launch a browser. |
| `--core <path>` | Use a specific `herdr-core` binary. |
| `--data-dir <path>` | State directory. Default `~/.hernpx`. |

Environment: `HERNPX_CORE_BIN`, `HERNPX_PORT`, `HERNPX_DATA_DIR`, `HERNPX_OPEN=0`, `HERNPX_TOKEN`.

The printed URL contains a one-time token. Opening it sets an HttpOnly cookie; the server rejects requests without it. The server binds to `127.0.0.1` only.

## How it fits together

```text
browser (Preact + xterm.js)
   │  WebSocket: workspace intents, base64 terminal bytes
   ▼
hernpx server (Node)
   ├─ workspace.json + events.jsonl   ~/.hernpx/
   ├─ auth, static assets, WS bridge
   ▼  one `herdr-core connect` child
Herdr core (JSON-RPC, framed attach channels)
   ▼
programs / agents in PTYs
```

- `terminal.attach` with `observe: false` is the live view: DATA frames both ways, CREDIT for flow control, RESIZE from the pane.
- Hidden tabs unmount and detach; they rehydrate from `history` on return.
- `events.subscribe` supplies snapshots and fact changes; the activity log records events, not full output.
- The core already owns scrollback. `hernpx` never stores terminal video.

## Memory, honestly

`hernpx` removes the native UI, not the agents. Expect **~300–400 MB** for browser tab + Node server + idle core. Agent processes are separate, typically 150–500 MB each. A browser client does not make agents smaller.

The real scaling path is remote cores: run the core and agents on a beefy machine, open the workspace from a thin client. v0 connects to the local core; the server is structured for multiple cores.

## Development

```sh
npm install
npm run build        # tsc + vite
node dist/cli.js --no-open
npm run typecheck
```

Source layout:

```text
src/cli.ts              npx entry
src/core/binary.ts      resolve / verify / download herdr-core
src/core/framed.ts      framed wire format
src/core/client.ts      JSON-RPC + attach streams
src/server/             HTTP/WS, auth, workspace, events, core manager
src/shared/types.ts     browser <-> server contract
web/                    Preact + xterm.js UI
docs/                   architecture flow + screenshots
```

The architecture flow is in [docs/herdr-system-flow.html](docs/herdr-system-flow.html).

## Limits / next

- v0.1: multiple cores (remote/SSH), reconnects per core, per-pane size leadership.
- Not yet: pane drag/resize, themes, file editor, git view, mobile layout, terminal replay.
- The workspace layout is stored by `hernpx`; the core has no spaces/tabs concept.

## License

MIT. Herdr Core is Apache-2.0; it is downloaded at runtime, not bundled.
