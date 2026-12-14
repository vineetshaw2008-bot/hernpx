import { useEffect, useRef } from 'preact/hooks';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { base64ToBytes } from '../lib.ts';
import type { ServerMessage } from '../../src/shared/types.ts';

type Props = {
  paneId: string;
  terminal: string;
  connected: boolean;
  generation: number;
  send: (msg: unknown) => void;
  register: (paneId: string, handler: (msg: ServerMessage) => void) => () => void;
  exited?: { reason: unknown } | null;
};

const THEME = {
  background: '#0b0d10',
  foreground: '#d7dce2',
  cursor: '#7dd3fc',
  selectionBackground: '#264a5e',
  black: '#1a1d22',
  red: '#f07178',
  green: '#8bd49c',
  yellow: '#e0af68',
  blue: '#7aa2f7',
  magenta: '#bb9af7',
  cyan: '#7dcfff',
  white: '#c0caf5',
  brightBlack: '#414868',
  brightRed: '#ff9cac',
  brightGreen: '#a9dc76',
  brightYellow: '#ffd580',
  brightBlue: '#9ab8ff',
  brightMagenta: '#d0a9ff',
  brightCyan: '#a4e8ff',
  brightWhite: '#e6edf3',
};

export function TerminalPane(props: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const term = new Terminal({
      fontFamily:
        '"JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
      fontSize: 13,
      lineHeight: 1.25,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 10_000,
      theme: THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);

    let disposed = false;
    let resizeTimer: number | undefined;

    const doFit = () => {
      try {
        fit.fit();
      } catch {
        return;
      }
      props.send({ type: 'resize', paneId: props.paneId, cols: term.cols, rows: term.rows });
    };

    const h = requestAnimationFrame(() => {
      if (disposed) return;
      doFit();
    });

    const off = props.register(props.paneId, (msg) => {
      if (msg.type === 'output') term.write(base64ToBytes(msg.data));
      if (msg.type === 'exit') {
        term.write('\r\n\x1b[2m[process exited]\x1b[0m\r\n');
      }
    });

    term.onData((data) => {
      props.send({ type: 'input', paneId: props.paneId, data });
    });

    props.send({ type: 'attach', paneId: props.paneId, terminal: props.terminal, cols: term.cols, rows: term.rows, history: 2000 });

    const observer = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(doFit, 80);
    });
    observer.observe(host);

    term.focus();

    return () => {
      disposed = true;
      cancelAnimationFrame(h);
      window.clearTimeout(resizeTimer);
      observer.disconnect();
      off();
      props.send({ type: 'detach', paneId: props.paneId });
      term.dispose();
    };
    // generation changes on every (re)connect: rebuild the view from a fresh attach
  }, [props.terminal, props.generation]);

  return <div class="term-host" ref={hostRef} />;
}
