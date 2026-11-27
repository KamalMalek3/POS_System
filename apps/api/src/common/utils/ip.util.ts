import * as net from 'node:net';

export function normalizeClientIp(rawIp: string | undefined): string | null {
  if (!rawIp) {
    return null;
  }
  const first = rawIp.split(',')[0]?.trim() ?? '';
  const stripped = first.startsWith('::ffff:') ? first.slice(7) : first;
  return net.isIP(stripped) !== 0 ? stripped : null;
}
