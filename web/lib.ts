export function newId(prefix: string): string {
  const rand = crypto.getRandomValues(new Uint8Array(4));
  return `${prefix}_${Array.from(rand, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function statusTone(state: string | undefined | null): string {
  switch (state) {
    case 'working':
      return 'working';
    case 'blocked':
      return 'blocked';
    case 'error':
      return 'error';
    case 'done':
      return 'done';
    case 'finished':
      return 'finished';
    case 'live':
      return 'live';
    default:
      return 'idle';
  }
}

export function shortPath(path: string | undefined): string {
  if (!path) return '';
  const home = '/home/';
  if (path.startsWith(home)) {
    const rest = path.slice(home.length);
    const idx = rest.indexOf('/');
    return idx >= 0 ? `~${rest.slice(idx)}` : path;
  }
  if (path.startsWith('/root')) return path.replace('/root', '~');
  return path;
}
