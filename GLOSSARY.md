# Glossary

- **Core** — `herdr-core` (`hc`), the headless runtime. Owns terminals, PTYs,
  screens, history, machines, documents, and program-reported status.
- **Attach** — a framed, bidirectional byte stream to one terminal. Interactive
  viewers use `observe: false`, so they can type and resize.
- **Observer** — an attach with `observe: true`: read-only, no input, no resize.
- **Space** — a `hernpx` grouping of tabs (e.g. one project). Not a core concept.
- **Tab** — a `hernpx` view with 1–4 panes. Not a core concept.
- **Pane** — one terminal view inside a tab. The pane id is a browser/server
  routing key; the core only knows terminal addresses (`t7`).
- **Address** — stable per-core terminal id (`t7`), or `machine/t7` for a remote
  machine.
- **Framed mode** — binary envelope after `hello {framed:true}`:
  `[channel u32][kind u8][len u32][payload]`.
- **Credit** — flow-control frame telling the core how many bytes a viewer has
  consumed.
- **OSC 7501** — program status protocol. Core only reports working / blocked /
  done / error / idle when a program says so; never inferred from screen text.
- **Activity** — append-only JSONL of core facts (created, status, finished,
  removed, …), not terminal output.
