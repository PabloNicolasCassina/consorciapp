import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { id, now } from './store.mjs';

// Codes, credentials and sessions live in their own tables so they never travel
// inside the state document: /api/state and the JSON backup must never expose them.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 10;
const CODE_MINUTES = 15;
export const SESSION_HOURS = 720;
const SLIDING_RENEW_HOURS = 24;
const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 2;
const PREDICTABLE_PINS = new Set(['123456', '654321', '121212', '112233', '000000', '111111']);

// Each lock lasts twice as long as the previous one, up to an hour. A correct sign-in
// or a new code starts over.
export const lockMinutes = previousLocks => Math.min(60, LOCK_MINUTES * 2 ** previousLocks);

export const digest = value => createHash('sha256').update(String(value)).digest('hex');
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

// A six-digit PIN is a small space, so the stored form is salted scrypt, not a
// plain hash: an offline guess of a million combinations must still cost hours.
export function checkPin(pin) {
  const clean = String(pin ?? '').replace(/\D/g, '');
  if (clean.length !== 6) throw new Error('El PIN debe tener exactamente 6 dígitos');
  if (PREDICTABLE_PINS.has(clean)) throw new Error('Elegí un PIN menos predecible');
  return clean;
}

export const hashSecret = (secret, salt) => scryptSync(secret, Buffer.from(salt, 'hex'), 32).toString('hex');
export const sameSecret = (a, b) => {
  const left = Buffer.from(String(a), 'hex');
  const right = Buffer.from(String(b), 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
};

export function createAuth(db) {
  const activeCode = unitId => db.prepare('SELECT * FROM auth_codes WHERE unit_id=? AND used_at IS NULL ORDER BY created_at DESC LIMIT 1').get(unitId);
  const credential = unitId => db.prepare('SELECT * FROM auth_credentials WHERE unit_id=?').get(unitId);

  // A wrong guess must never destroy a legitimate credential: a burst of failures
  // only locks that unit for a couple of minutes.
  const registerFailure = unitId => {
    const active = activeCode(unitId);
    if (!active) return;
    const attempts = active.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) db.prepare('UPDATE auth_codes SET attempts=0, locked_until=? WHERE id=?').run(iso(Date.now() + LOCK_MINUTES * 60000), active.id);
    else db.prepare('UPDATE auth_codes SET attempts=? WHERE id=?').run(attempts, active.id);
  };

  const registerPinFailure = row => {
    const attempts = row.failed_attempts + 1;
    if (attempts >= MAX_ATTEMPTS) db.prepare('UPDATE auth_credentials SET failed_attempts=0, locked_until=?, lock_count=lock_count+1 WHERE unit_id=?').run(iso(Date.now() + lockMinutes(row.lock_count) * 60000), row.unit_id);
    else db.prepare('UPDATE auth_credentials SET failed_attempts=? WHERE unit_id=?').run(attempts, row.unit_id);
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

    hasPin(unitId) {
      return !!credential(unitId);
    },

    setPin(unitId, pin) {
      const clean = checkPin(pin);
      const salt = randomBytes(16).toString('hex');
      const hash = hashSecret(clean, salt);
      const at = now();
      const existing = credential(unitId);
      if (existing) db.prepare('UPDATE auth_credentials SET salt=?, pin_hash=?, failed_attempts=0, locked_until=NULL, lock_count=0, updated_at=? WHERE unit_id=?').run(salt, hash, at, unitId);
      else db.prepare('INSERT INTO auth_credentials (unit_id, salt, pin_hash, failed_attempts, locked_until, created_at, updated_at, last_login_at) VALUES (?,?,?,0,NULL,?,?,NULL)').run(unitId, salt, hash, at, at);
      return true;
    },

    verifyPin(unitId, pin) {
      const row = credential(unitId);
      if (!row) throw new Error('Esta unidad todavía no tiene PIN. Pedí a la administración un código de alta.');
      if (row.locked_until && row.locked_until > now()) throw new Error(`Demasiados intentos fallidos. Volvé a intentar en ${Math.ceil((new Date(row.locked_until).getTime() - Date.now()) / 60000)} minutos o pedí un código a la administración.`);
      const clean = String(pin ?? '').replace(/\D/g, '');
      if (clean.length !== 6 || !sameSecret(hashSecret(clean, row.salt), row.pin_hash)) {
        registerPinFailure(row);
        throw new Error('PIN incorrecto');
      }
      db.prepare('UPDATE auth_credentials SET failed_attempts=0, locked_until=NULL, lock_count=0, last_login_at=? WHERE unit_id=?').run(now(), unitId);
      return true;
    },

    credential(unitId) {
      const row = credential(unitId);
      return row ? { hasPin: true, lastLoginAt: row.last_login_at || null, updatedAt: row.updated_at } : { hasPin: false, lastLoginAt: null, updatedAt: null };
    },

    accessSummary() {
      return Object.fromEntries(db.prepare('SELECT unit_id, last_login_at, updated_at FROM auth_credentials').all().map(row => [row.unit_id, { hasPin: true, lastLoginAt: row.last_login_at || null, updatedAt: row.updated_at }]));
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
      // Sliding window: extend at most once a day, so a device used regularly stays
      // signed in without a write on every request.
      const renewBefore = iso(Date.now() + (SESSION_HOURS - SLIDING_RENEW_HOURS) * 3600000);
      if (row.expires_at < renewBefore) {
        const expiresAt = iso(Date.now() + SESSION_HOURS * 3600000);
        db.prepare('UPDATE auth_sessions SET expires_at=? WHERE token_hash=?').run(expiresAt, row.token_hash);
        return { unitId: row.unit_id, expiresAt, renewed: true };
      }
      return { unitId: row.unit_id, expiresAt: row.expires_at };
    },

    closeSession(token) {
      if (!token) return false;
      const result = db.prepare('UPDATE auth_sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL').run(now(), digest(token));
      return result.changes > 0;
    },

    revokeSessions(unitId) {
      const result = db.prepare('UPDATE auth_sessions SET revoked_at=? WHERE unit_id=? AND revoked_at IS NULL').run(now(), unitId);
      return result.changes;
    },

    purgeExpired() {
      const at = now();
      db.prepare('DELETE FROM auth_codes WHERE expires_at < ? AND used_at IS NOT NULL').run(at);
      db.prepare('DELETE FROM auth_sessions WHERE expires_at < ?').run(at);
    },
  };
}
