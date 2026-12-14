# ADR 0001 — A browser workspace for Herdr cores

Status: accepted · 2026-12-14

## Context

Herdr ships a headless core (`herdr-core`, JSON-RPC over a socket) and a native
GPUI app. The goal is a workspace that runs on low-RAM machines and can later
drive remote cores, launched with `npx hernpx@latest`.

## Decision

- `hernpx` is a browser client for cores, not a port or wrapper of the native
  app. It does not embed GPUI or reproduce app-only features.
- The Node server owns the workspace model (spaces, tabs, pane layouts, focus)
  and persists it in `~/.hernpx/workspace.json`. The core has no such model.
- The core remains the source of truth for terminals, PTYs, screens, history,
  and status. `hernpx` stores events plus a workspace, never full output.
- Interactive panes attach with `observe: false`; typed input and resize travel
  on the attach channel. Hidden panes detach and rehydrate from history.
- Multi-core support is a server-level design from day one, even though v0
  connects to the local core only.
- No native Node modules. The published package ships built JS and web assets,
  so `npx` installs without a compiler.

## Consequences

- Layout sync is our problem; a lost workspace file must not delete terminals.
  Unknown core terminals are listed for reassignment.
- A browser does not reduce agent memory. The honest idle budget is UI + server
  + core, roughly 300–400 MB, excluding agent processes.
- Features that depend on GPUI rendering (app-only panes, native menus) are out
  of scope until the core exposes equivalent data.
