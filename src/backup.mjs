import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore, validateState } from './store.mjs';

// Full copies of the database, accounts included. The JSON export stays as the
// portable format; these are for getting the office back exactly as it was.
export const KEEP = 14;
const EVERY_HOURS = 24;
const COPY = /^(auto|manual|pre-restore)-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.sqlite$/;

export const backupFolder = path => join(dirname(path), 'backups');
const stamp = date => date.toISOString().replace(/[:.]/g, '-');

export function listBackups(path, kinds = ['auto']) {
  const folder = backupFolder(path);
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter(name => kinds.includes(COPY.exec(name)?.[1]))
    .map(name => ({ name, path: join(folder, name), at: name.replace(COPY, '$2T$3:$4:$5.$6Z') })).sort((a, b) => a.at.localeCompare(b.at));
}

export function checkBackup(path) {
  if (!existsSync(path)) throw new Error(`No existe el respaldo ${path}`);
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('contenido dañado');
    const units = db.prepare("SELECT COUNT(*) AS n FROM entities WHERE collection='units'").get().n;
    // A healthy file can still hold unreadable content.
    for (const row of db.prepare('SELECT data FROM entities').all()) JSON.parse(row.data);
    if (!JSON.parse(db.prepare("SELECT data FROM documents WHERE name='settings'").get()?.data ?? 'null')) throw new Error('falta la configuración (settings)');
    return { units };
  } catch (e) { throw new Error(`El respaldo no se puede usar: ${e.message}`); } finally { db?.close(); }
}

// Written aside, checked, and only then given its final name: a copy that is listed
// is always complete. Old automatic copies go only after the new one is safe.
export function createBackup(store, path, { now = new Date(), prefix = 'auto', keep = KEEP } = {}) {
  const folder = backupFolder(path); mkdirSync(folder, { recursive: true, mode: 0o700 });
  const target = join(folder, `${prefix}-${stamp(now)}.sqlite`); const partial = `${target}.partial`;
  try {
    rmSync(partial, { force: true }); writeFileSync(partial, '', { mode: 0o600 });
    store.copyTo(partial); checkBackup(partial); renameSync(partial, target);
  } catch (e) { rmSync(partial, { force: true }); throw e; }
  if (prefix === 'auto') for (const old of listBackups(path).slice(0, -keep)) rmSync(old.path);
  return target;
}

export function createSchedule(store, path) {
  let error = null;
  return {
    run(now = new Date()) {
      try {
        const last = listBackups(path).at(-1);
        if (last && now - new Date(last.at) < EVERY_HOURS * 3600000) { error = null; return null; }
        const created = createBackup(store, path, { now }); error = null; return created;
      } catch (e) { error = e.message; console.error(`No se pudo crear el respaldo automático: ${e.message}`); return null; }
    },
    status() {
      try { return { lastAt: listBackups(path).at(-1)?.at ?? null, error }; } catch (e) { return { lastAt: null, error: e.message }; }
    },
  };
}

// Every open connection holds a shared lock, so leaving WAL mode fails while the
// application is running, whatever port or container it uses.
function requireClosed(path) {
  let db;
  try { db = new DatabaseSync(path); db.exec('PRAGMA busy_timeout=0'); db.prepare('PRAGMA journal_mode=DELETE').get(); }
  catch (e) { if (/locked|busy/i.test(e.message)) throw new Error('La aplicación está abierta con esta base. Detenela antes de restaurar.'); }
  finally { db?.close(); }
}

// Everything is prepared on a copy. The current database is replaced at the very end,
// in one step, so a failure or an interruption leaves it as it was.
function prepare(from, incoming) {
  copyFileSync(from, incoming); chmodSync(incoming, 0o600);
  const store = openStore(incoming);
  try {
    store.mutate(s => {
      validateState(s);
      // Whatever was waiting then may have been sent or answered since: a person decides.
      for (const o of s.outbox) if (o.status === 'queued') { o.status = 'uncertain'; o.error = 'Restaurado de un respaldo. Verificá en el servicio que no se haya enviado antes de reintentar.'; }
      for (const i of s.inbox) if (i.channel === 'whatsapp' && i.status === 'queued') { i.status = 'failed'; i.error = 'Restaurado de un respaldo. Revisá si ya se respondió antes de reintentar.'; }
    });
  } finally { store.close(); }
  // Sessions and codes from the past must not come back to life.
  const db = new DatabaseSync(incoming);
  try { for (const table of ['staff_sessions', 'staff_invites', 'auth_sessions', 'auth_codes']) db.exec(`DELETE FROM ${table}`); db.prepare('PRAGMA journal_mode=DELETE').get(); } finally { db.close(); }
}

export function restoreBackup(from, path, { now = new Date() } = {}) {
  checkBackup(from);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) requireClosed(path);
  const incoming = `${path}.incoming`; const discard = () => { for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(incoming + suffix, { force: true }); };
  discard();
  try {
    prepare(from, incoming);
    let previous = null;
    if (existsSync(path)) {
      try { const store = openStore(path); try { previous = createBackup(store, path, { now, prefix: 'pre-restore' }); } finally { store.close(); } }
      catch {
        // A damaged database cannot be copied by SQLite, but it may still be repairable.
        previous = join(backupFolder(path), `pre-restore-${stamp(now)}.sqlite.damaged`); mkdirSync(dirname(previous), { recursive: true, mode: 0o700 });
        for (const suffix of ['', '-wal']) if (existsSync(path + suffix)) copyFileSync(path + suffix, previous + suffix);
      }
    }
    for (const suffix of ['-wal', '-shm']) rmSync(path + suffix, { force: true });
    renameSync(incoming, path);
    return { previous };
  } catch (e) { discard(); throw e; }
}
