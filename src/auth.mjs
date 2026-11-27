import { createHash, randomBytes } from 'node:crypto';
import { id, now } from './store.mjs';

// Codes and sessions live in their own tables so they never travel inside the
// state document: /api/state and the JSON backup must never expose them.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 10;
const CODE_MINUTES = 15;
const SESSION_HOURS = 12;
const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 2;

const digest = value => createHash('sha256').update(String(value)).digest('hex');
const iso = milliseconds => new Date(milliseconds).toISOString();

export function generateAccessCode(length = CODE_LENGTH) {
  const bytes = randomBytes(length);
  let code = '';
  for (let index = 0; index < length; index++) code += ALPHABET[bytes[index] % ALPHABET.length];
  return code;
}

export function normalizeCode(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z2-9]/g, '');
}

export function createAuth(db) {
  const activeCode = unitId => db.prepare('SELECT * FROM auth_codes WHERE unit_id=? AND used_at IS NULL ORDER BY created_at DESC LIMIT 1').get(unitId);
  // A wrong guess must never destroy a legitimate code: a burst of failures only
  // locks that unit for a couple of minutes, and issuing a new code clears it.
  const registerFailure = unitId => {
    const active = activeCode(unitId);
    if (!active) return;
    const attempts = active.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) db.prepare('UPDATE auth_codes SET attempts=0, locked_until=? WHERE id=?').run(iso(Date.now() + LOCK_MINUTES * 60000), active.id);
    else db.prepare('UPDATE auth_codes SET attempts=? WHERE id=?').run(attempts, active.id);
  };

  return {
    issueCode(unitId, { minutes = CODE_MINUTES } = {}) {
      const code = generateAccessCode();
      const created = Date.now();
      const createdAt = iso(created);
      const expiresAt = iso(created + minutes * 60000);
      const rowId = id('code');
      db.prepare('UPDATE auth_codes SET used_at=? WHERE unit_id=? AND used_at IS NULL').run(createdAt, unitId);
      db.prepare('INSERT INTO auth_codes (id, unit_id, code_hash, created_at, expires_at, used_at, attempts, locked_until) VALUES (?,?,?,?,?,NULL,0,NULL)').run(rowId, unitId, digest(code), createdAt, expiresAt);
      return { code, expiresAt, minutes };
    },

    redeemCode(unitId, code) {
      const active = activeCode(unitId);
      if (active?.locked_until && active.locked_until > now()) throw new Error('Demasiados intentos fallidos. Esperá dos minutos y volvé a intentar.');
      const clean = normalizeCode(code);
      const row = clean ? db.prepare('SELECT * FROM auth_codes WHERE code_hash=?').get(digest(clean)) : undefined;
      if (!row || row.unit_id !== unitId) {
        registerFailure(unitId);
        throw new Error('Código inválido o vencido');
      }
      if (row.used_at) throw new Error('Ese código ya fue usado. Pedí uno nuevo a la administración.');
      if (row.expires_at <= now()) throw new Error('El código venció. Pedí uno nuevo a la administración.');
      db.prepare('UPDATE auth_codes SET used_at=? WHERE id=?').run(now(), row.id);
      return true;
    },

    openSession(unitId, { hours = SESSION_HOURS } = {}) {
      const token = randomBytes(32).toString('base64url');
      const created = Date.now();
      const expiresAt = iso(created + hours * 3600000);
      db.prepare('INSERT INTO auth_sessions (token_hash, unit_id, created_at, expires_at, revoked_at) VALUES (?,?,?,?,NULL)').run(digest(token), unitId, iso(created), expiresAt);
      return { token, expiresAt, hours };
    },

    sessionFrom(token) {
      if (!token) return null;
      const row = db.prepare('SELECT * FROM auth_sessions WHERE token_hash=?').get(digest(token));
      if (!row || row.revoked_at || row.expires_at <= now()) return null;
      return { unitId: row.unit_id, expiresAt: row.expires_at };
    },

    closeSession(token) {
      if (!token) return false;
      const result = db.prepare('UPDATE auth_sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL').run(now(), digest(token));
      return result.changes > 0;
    },

    purgeExpired() {
      const at = now();
      db.prepare('DELETE FROM auth_codes WHERE expires_at < ? AND used_at IS NOT NULL').run(at);
      db.prepare('DELETE FROM auth_sessions WHERE expires_at < ?').run(at);
    },
  };
}
