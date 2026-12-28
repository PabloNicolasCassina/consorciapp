import { createHash } from 'node:crypto';
import { isIPv6 } from 'node:net';

// Failed sign-ins per origin, on top of the lock each account has. The account lock
// stops guessing one password; this stops trying one password on many accounts.
export const MAX_FAILURES = 20;
export const WINDOW_MINUTES = 15;
const MAX_ORIGINS = 10000;

// Only our own proxy can reach the app, so it wrote the last hop.
// Anything before it was declared by the visitor and cannot be trusted.
export function originOf(req) {
  const address = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim();
  if (!address) return 'local';
  if (!isIPv6(address) || address.startsWith('::ffff:')) return address.replace('::ffff:', '');
  // A single home or server gets a whole /64: count it as one origin.
  const [head, tail = ''] = address.toLowerCase().split('::');
  const left = head ? head.split(':') : []; const right = tail ? tail.split(':') : [];
  const groups = address.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':');
}

export function createAttempts() {
  const origins = new Map();
  const current = origin => {
    const entry = origins.get(origin);
    if (entry && entry.until <= Date.now()) { origins.delete(origin); return undefined; }
    return entry;
  };
  return {
    check(origin) {
      const entry = current(origin);
      if (!entry || entry.failures < MAX_FAILURES) return;
      const seconds = Math.ceil((entry.until - Date.now()) / 1000);
      throw Object.assign(new Error(`Demasiados intentos fallidos desde esta conexión. Probá de nuevo en ${Math.ceil(seconds / 60)} minutos.`), { status: 429, retryAfter: seconds });
    },
    // `secret` is for credentials that a browser or a script resends on its own. The same
    // wrong one again is not another guess, so an old key counts once per window.
    fail(origin, secret) {
      const entry = current(origin); const seen = secret && createHash('sha256').update(secret).digest('hex');
      if (entry) { if (!seen || !entry.seen.has(seen)) entry.failures++; if (seen) entry.seen.add(seen); return; }
      if (origins.size >= MAX_ORIGINS) for (const key of [...origins.keys()]) current(key);
      if (origins.size >= MAX_ORIGINS) origins.delete(origins.keys().next().value);
      origins.set(origin, { failures: 1, seen: new Set(seen ? [seen] : []), until: Date.now() + WINDOW_MINUTES * 60000 });
    },
  };
}
