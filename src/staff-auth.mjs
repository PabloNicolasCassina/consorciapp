import { randomBytes } from 'node:crypto';
import { digest, generateAccessCode, hashSecret, lockMinutes, normalizeCode, sameSecret } from './auth.mjs';
import { id, now } from './store.mjs';

// Office accounts. Like the resident tables, nothing here travels inside the state
// document, so /api/state and the JSON backup never carry a password or a session.
export const STAFF_SESSION_HOURS = 12;
const INVITE_HOURS = 24;
const MAX_ATTEMPTS = 5;
// One answer for every failure, so nobody can find out which users exist or are locked.
const WRONG_LOGIN = 'Usuario o contraseña incorrectos. Después de cinco intentos fallidos la espera va de dos minutos a una hora.';
const COMMON_PASSWORDS = new Set(['1234567890', '0123456789', 'contraseña', 'contrasena', 'password123', 'qwertyuiop', 'consorcio123']);

const later = hours => new Date(Date.now() + hours * 3600000).toISOString();
const normalizeUsername = value => String(value ?? '').trim().toLowerCase();
const plain = value => (typeof value === 'string' ? value.normalize('NFC') : '');

export function checkUsername(value) {
  const username = normalizeUsername(value);
  if (!/^[a-z0-9][a-z0-9._@-]{2,59}$/.test(username)) throw new Error('El usuario lleva entre 3 y 60 letras sin acentos, números, puntos, guiones o arroba');
  return username;
}

export function checkPassword(value, username) {
  const password = plain(value);
  if (password.length < 10 || password.length > 200) throw new Error('La contraseña debe tener entre 10 y 200 caracteres');
  const lower = password.toLowerCase();
  if (lower === username || COMMON_PASSWORDS.has(lower) || new Set(lower).size < 4) throw new Error('Elegí una contraseña menos predecible');
  return password;
}

export function createStaffAuth(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS staff_credentials (
    staff_id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    lock_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    last_login_at TEXT
  );
  CREATE TABLE IF NOT EXISTS staff_invites (
    id TEXT PRIMARY KEY,
    staff_id TEXT NOT NULL,
    code_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS staff_sessions (
    token_hash TEXT PRIMARY KEY,
    staff_id TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );`);
  // Accounts created before the growing lock existed gain the column in place.
  if (!db.prepare('PRAGMA table_info(staff_credentials)').all().some(column => column.name === 'lock_count')) {
    db.exec('ALTER TABLE staff_credentials ADD COLUMN lock_count INTEGER NOT NULL DEFAULT 0');
  }
  db.prepare('DELETE FROM staff_invites WHERE expires_at <= ?').run(now());
  db.prepare('DELETE FROM staff_sessions WHERE expires_at <= ?').run(now());

  // Counts rows, not usable accounts: an unexpected state must keep the panel
  // closed, never fall back to the shared mode.
  const enabled = () => !!db.prepare('SELECT 1 FROM staff_credentials LIMIT 1').get();
  const requireInvitable = staff => {
    if (!staff?.active) throw new Error('La persona no existe o está dada de baja');
    if (!enabled() && staff.role !== 'admin') throw new Error('La primera cuenta tiene que ser de administración');
  };
  const openSession = staffId => {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = later(STAFF_SESSION_HOURS);
    db.prepare('INSERT INTO staff_sessions (token_hash, staff_id, expires_at) VALUES (?,?,?)').run(digest(token), staffId, expiresAt);
    return { token, staffId, expiresAt };
  };

  return {
    enabled,

    // A new code replaces the previous one. The current password keeps working
    // until the code is used, so a mistaken request locks nobody out.
    invite(staff) {
      requireInvitable(staff);
      const code = generateAccessCode();
      const expiresAt = later(INVITE_HOURS);
      db.prepare('DELETE FROM staff_invites WHERE staff_id=?').run(staff.id);
      db.prepare('INSERT INTO staff_invites (id, staff_id, code_hash, expires_at) VALUES (?,?,?,?)').run(id('invite'), staff.id, digest(code), expiresAt);
      return { code, expiresAt, hours: INVITE_HOURS };
    },

    // Everything is validated before the code is spent, so a typo cannot burn it.
    redeem(staffList, { code, username, password }) {
      const invite = db.prepare('SELECT * FROM staff_invites WHERE code_hash=?').get(digest(normalizeCode(code)));
      if (!invite || invite.expires_at <= now()) throw new Error('Código inválido o vencido. Pedí uno nuevo a administración.');
      requireInvitable(staffList.find(x => x.id === invite.staff_id));
      const user = checkUsername(username);
      const secret = checkPassword(password, user);
      if (db.prepare('SELECT 1 FROM staff_credentials WHERE username=? AND staff_id<>?').get(user, invite.staff_id)) throw new Error('Ese usuario ya está en uso');
      const salt = randomBytes(16).toString('hex');
      const hash = hashSecret(secret, salt);
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM staff_invites WHERE id=?').run(invite.id);
        db.prepare('DELETE FROM staff_sessions WHERE staff_id=?').run(invite.staff_id);
        db.prepare('DELETE FROM staff_credentials WHERE staff_id=?').run(invite.staff_id);
        db.prepare('INSERT INTO staff_credentials (staff_id, username, salt, password_hash, updated_at, last_login_at) VALUES (?,?,?,?,?,?)').run(invite.staff_id, user, salt, hash, now(), now());
        const session = openSession(invite.staff_id);
        db.exec('COMMIT');
        return session;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },

    login(staffList, { username, password }) {
      const row = db.prepare('SELECT * FROM staff_credentials WHERE username=?').get(normalizeUsername(username));
      const secret = plain(password).slice(0, 201);
      // An unknown user costs the same work as a known one.
      const matches = sameSecret(hashSecret(secret, row?.salt ?? '00'.repeat(16)), row?.password_hash ?? '');
      if (!row || (row.locked_until && row.locked_until > now())) throw new Error(WRONG_LOGIN);
      if (!matches) {
        const attempts = row.failed_attempts + 1;
        const locked = attempts >= MAX_ATTEMPTS;
        db.prepare('UPDATE staff_credentials SET failed_attempts=?, locked_until=?, lock_count=lock_count+? WHERE staff_id=?').run(locked ? 0 : attempts, locked ? later(lockMinutes(row.lock_count) / 60) : null, locked ? 1 : 0, row.staff_id);
        throw new Error(WRONG_LOGIN);
      }
      if (!staffList.some(x => x.id === row.staff_id && x.active)) throw new Error(WRONG_LOGIN);
      db.prepare('UPDATE staff_credentials SET failed_attempts=0, locked_until=NULL, lock_count=0, last_login_at=? WHERE staff_id=?').run(now(), row.staff_id);
      return openSession(row.staff_id);
    },

    // The caller passes the current staff, so a deactivation applies to the next request.
    sessionFrom(token, staffList) {
      if (!token) return null;
      const row = db.prepare('SELECT * FROM staff_sessions WHERE token_hash=?').get(digest(token));
      if (!row || row.expires_at <= now() || !staffList.some(x => x.id === row.staff_id && x.active)) return null;
      return { staffId: row.staff_id, expiresAt: row.expires_at };
    },

    closeSession(token) {
      return db.prepare('DELETE FROM staff_sessions WHERE token_hash=?').run(digest(token)).changes > 0;
    },

    // Every pending code goes too: whoever leaves may have kept one made for someone else.
    revoke(staffId) {
      db.exec('DELETE FROM staff_invites');
      for (const table of ['staff_sessions', 'staff_credentials']) db.prepare(`DELETE FROM ${table} WHERE staff_id=?`).run(staffId);
    },

    summary() {
      return Object.fromEntries(db.prepare('SELECT staff_id, username, last_login_at FROM staff_credentials').all().map(row => [row.staff_id, { username: row.username, lastLoginAt: row.last_login_at }]));
    },
  };
}
