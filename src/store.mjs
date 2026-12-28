import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAuth } from './auth.mjs';
import { createStaffAuth } from './staff-auth.mjs';

export const id = prefix => `${prefix}_${randomUUID().slice(0, 12)}`;
export const now = () => new Date().toISOString();
export function audit(s, action, detail, actor = 'sistema') { s.audit.push({ id: id('evt'), at: now(), actor, action, detail }); }

export function seed() {
  return {
    buildings: [
      { id: '30', name: 'Porres', address: 'Av. Colón 1234 · Córdoba', bankAccount: 'porres-demo', bankAlias: 'consorcio.porres.demo', surchargeBps: 200 },
      { id: '40', name: 'Torre Norte', address: 'San Martín 850 · Córdoba', bankAccount: 'norte-demo', bankAlias: 'torre.norte.demo', surchargeBps: 200 }
    ],
    units: [
      ...['01', '02', '03', '04'].map((code, i) => ({ id: `30${code}`, buildingId: '30', code, name: `Departamento ${Number(code)}`, owner: ['Lucía Gómez', 'Martín Suárez', 'Ana Torres', 'Pedro López'][i], email: `unidad${code}@example.com`, phone: `54935100000${code}`, transferAlias: `porres.unidad${code}.demo`, aliasVerified: false, shareBps: 2500, payerId: `PAGADOR-DEMO-${code}` })),
      ...['01', '02'].map((code, i) => ({ id: `40${code}`, buildingId: '40', code, name: `Departamento ${Number(code)}`, owner: ['Sofía Ruiz', 'Diego Díaz'][i], email: `norte${code}@example.com`, phone: `54935100001${code}`, transferAlias: `norte.unidad${code}.demo`, aliasVerified: false, shareBps: i ? 4000 : 6000, payerId: `NORTE-DEMO-${code}` }))
    ],
    staff: [
      { id: 'staff_1', name: 'Administración', phone: '5493511111111', role: 'admin', active: true },
      { id: 'staff_2', name: 'Contaduría', phone: '5493512222222', role: 'accountant', active: true },
      { id: 'staff_3', name: 'Laura · Operaciones', phone: '5493513333333', role: 'operator', active: true }
    ],
    providers: [{ id: 'provider_1', name: 'Juan Pérez', specialty: 'Plomería', phone: '5493514444444', consent: false }],
    claims: [
      { id: 'REC-1001', unitId: '3001', channel: 'whatsapp', sender: '5493510000001', title: 'Filtración de agua en el techo', description: 'El inquilino informa ingreso de agua desde el techo del baño. Solicita revisión.', priority: 'alta', status: 'pendiente_autorizacion', assignee: 'staff_3', createdAt: now(), updatedAt: now(), trelloId: null, trelloUrl: null, messages: [{ text: 'Hay agua entrando desde el techo del baño.', channel: 'whatsapp', at: now() }] },
      { id: 'REC-1002', unitId: '3003', channel: 'gmail', sender: 'unidad03@example.com', title: 'Consulta sobre saldo de expensas', description: 'La propietaria pide el detalle de su saldo anterior.', priority: 'normal', status: 'nuevo', assignee: null, createdAt: now(), updatedAt: now(), trelloId: null, trelloUrl: null, messages: [{ text: 'Quiero entender el saldo que figura en mi boleta.', channel: 'gmail', at: now() }] }
    ],
    approvals: [{ id: 'approval_demo', claimId: 'REC-1001', providerId: 'provider_1', status: 'pending', scope: 'Contactar al plomero para pedir disponibilidad. No autoriza gastos.', expiresAt: new Date(Date.now() + 86400000).toISOString(), createdAt: now(), actor: null }],
    payments: [], expenses: [], periods: [{ id: '30:2026-08', buildingId: '30', period: '2026-08', due1: '2026-09-10', due2: '2026-09-20', cutoff: '2026-09-20', status: 'issued', totalExpenses: 40000000, identificationAdjustment: 10 }],
    invoices: ['01', '02', '03', '04'].map(code => ({ id: `FAC-202608-30${code}`, buildingId: '30', unitId: `30${code}`, period: '2026-08', due1: '2026-09-10', due2: '2026-09-20', currentCents: 10000000, previousBalanceCents: 0, identificationAdjustment: Number(code), totalCents: 10000000 + Number(code), secondCents: 10200000 + Number(code), surchargeCents: 200000, issuedAt: now(), portalToken: randomUUID() })),
    ledger: ['01', '02', '03', '04'].map(code => ({ id: id('ledger'), unitId: `30${code}`, period: '2026-08', type: 'charge', amount: 10000000 + Number(code), description: 'Expensas agosto + ajuste identificador', date: '2026-09-01', invoiceId: `FAC-202608-30${code}` })),
    appointments: [], outbox: [], inbox: [], sessions: [], audit: [], paymentNotices: [], statementImports: [], settings: { employeeGroupName: 'Oficina · Consorcios', groupMode: 'manual', matchMode: 'review', timezone: 'America/Argentina/Cordoba', slotMinutes: 30 }
  };
}

const COLLECTIONS = ['buildings', 'units', 'staff', 'providers', 'claims', 'approvals', 'payments', 'expenses', 'periods', 'invoices', 'ledger', 'appointments', 'outbox', 'inbox', 'sessions', 'audit'];
// Collections added after the first release: older backups simply do not have
// them, so a missing one is normalized to an empty list instead of rejected.
const OPTIONAL_COLLECTIONS = ['paymentNotices', 'statementImports'];
const ALL_COLLECTIONS = [...COLLECTIONS, ...OPTIONAL_COLLECTIONS];

// Imported backups are untrusted input: the shape the domain reads must be there
// before anything replaces live data.
export function validateState(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('El respaldo no contiene un estado válido');
  for (const name of COLLECTIONS) if (!Array.isArray(state[name])) throw new Error(`El respaldo no incluye la colección ${name}`);
  for (const name of OPTIONAL_COLLECTIONS) {
    if (state[name] === undefined) { state[name] = []; continue; }
    if (!Array.isArray(state[name])) throw new Error(`El respaldo no incluye la colección ${name}`);
  }
  if (!state.settings || typeof state.settings !== 'object' || Array.isArray(state.settings)) throw new Error('El respaldo no incluye la configuración');
  for (const name of ALL_COLLECTIONS) {
    const broken = state[name].findIndex(item => !item || typeof item !== 'object' || Array.isArray(item));
    if (broken >= 0) throw new Error(`El respaldo tiene una entrada inválida en ${name} (posición ${broken})`);
  }
  return state;
}

export function backupEnvelope(state) { return { version: 1, exportedAt: now(), data: state }; }

// Every collection is stored one row per entity, so a change to claims no longer
// rewrites the bank ledger and a damaged row cannot take the whole state down.
// The document shape is rebuilt on read, so the domain layer is unaffected.
function entityKey(entity, position, used) {
  const base = entity && typeof entity === 'object' ? (entity.id ?? entity.sourceId) : undefined;
  let key = base === undefined || base === null || base === '' ? `pos:${position}` : String(base);
  if (used.has(key)) key = `${key}#${position}`;
  used.add(key);
  return key;
}

function createSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS entities (
    collection TEXT NOT NULL,
    id TEXT NOT NULL,
    position INTEGER NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (collection, id)
  );
  CREATE INDEX IF NOT EXISTS entities_order ON entities(collection, position);
  CREATE TABLE IF NOT EXISTS documents (name TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS auth_codes (
    id TEXT PRIMARY KEY,
    unit_id TEXT NOT NULL,
    code_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT
  );
  CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,
    unit_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT
  );
  CREATE INDEX IF NOT EXISTS auth_codes_unit ON auth_codes(unit_id);
  CREATE TABLE IF NOT EXISTS auth_credentials (
    unit_id TEXT PRIMARY KEY,
    salt TEXT NOT NULL,
    pin_hash TEXT NOT NULL,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_login_at TEXT
  );`);
}

function readRaw(db) {
  const previous = { entities: new Map(), documents: new Map() };
  const state = /** @type {Record<string, any>} */ ({});
  const rows = db.prepare('SELECT collection, id, position, data FROM entities ORDER BY collection, position, id').all();
  for (const row of rows) {
    (state[row.collection] ||= []).push(JSON.parse(row.data));
    if (!previous.entities.has(row.collection)) previous.entities.set(row.collection, new Map());
    previous.entities.get(row.collection).set(row.id, { data: row.data, position: row.position });
  }
  for (const doc of db.prepare('SELECT name, data FROM documents').all()) {
    state[doc.name] = JSON.parse(doc.data);
    previous.documents.set(doc.name, doc.data);
  }
  for (const name of ALL_COLLECTIONS) if (!state[name]) state[name] = [];
  return { state, previous };
}

function writeDiff(db, state, previous) {
  const upsert = db.prepare('INSERT INTO entities (collection, id, position, data) VALUES (?, ?, ?, ?) ON CONFLICT(collection, id) DO UPDATE SET position=excluded.position, data=excluded.data');
  const remove = db.prepare('DELETE FROM entities WHERE collection=? AND id=?');
  for (const [name, value] of Object.entries(state)) {
    if (Array.isArray(value)) {
      const known = previous.entities.get(name) || new Map();
      const used = new Set();
      const current = new Set();
      value.forEach((entity, position) => {
        const key = entityKey(entity, position, used);
        current.add(key);
        const data = JSON.stringify(entity);
        const knownRow = known.get(key);
        if (!knownRow || knownRow.data !== data || knownRow.position !== position) upsert.run(name, key, position, data);
      });
      for (const key of known.keys()) if (!current.has(key)) remove.run(name, key);
    } else {
      const data = JSON.stringify(value);
      if (previous.documents.get(name) !== data) db.prepare('INSERT INTO documents (name, data) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data=excluded.data').run(name, data);
    }
  }
  for (const name of previous.entities.keys()) if (!(name in state)) db.exec(`DELETE FROM entities WHERE collection='${name.replace(/'/g, "''")}'`);
  for (const name of previous.documents.keys()) if (!(name in state)) db.prepare('DELETE FROM documents WHERE name=?').run(name);
}

function sameState(a, b) {
  for (const name of ALL_COLLECTIONS) if (JSON.stringify(a[name]) !== JSON.stringify(b[name])) return false;
  const keysA = Object.keys(a).filter(name => !ALL_COLLECTIONS.includes(name));
  const keysB = Object.keys(b).filter(name => !ALL_COLLECTIONS.includes(name));
  if (keysA.length !== keysB.length) return false;
  return keysA.every(name => JSON.stringify(a[name]) === JSON.stringify(b[name]));
}

// Existing databases keep a single JSON document in a `state` table. Migration
// runs inside one transaction and verifies the rebuilt document before renaming
// the legacy table, so a failure leaves the original data untouched.
function migrateLegacy(db) {
  const legacy = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='state'").get();
  if (!legacy) return false;
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare('SELECT data FROM state WHERE id=1').get();
    if (!row) { db.exec('ROLLBACK'); db.exec('ALTER TABLE state RENAME TO state_legacy'); return false; }
    const state = validateState(JSON.parse(row.data));
    writeDiff(db, state, { entities: new Map(), documents: new Map() });
    const check = readRaw(db);
    if (!sameState(state, check.state)) throw new Error('la copia no coincide con el documento original');
    db.exec('ALTER TABLE state RENAME TO state_legacy');
    db.exec('COMMIT');
    return true;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw new Error(`No se pudo migrar la base existente: ${e.message}`);
  }
}

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  createSchema(db);
  // Databases created before the temporary lockout existed gain the column in place.
  if (!db.prepare('PRAGMA table_info(auth_codes)').all().some(column => column.name === 'locked_until')) {
    db.exec('ALTER TABLE auth_codes ADD COLUMN locked_until TEXT');
  }
  if (!db.prepare('PRAGMA table_info(auth_credentials)').all().some(column => column.name === 'lock_count')) {
    db.exec('ALTER TABLE auth_credentials ADD COLUMN lock_count INTEGER NOT NULL DEFAULT 0');
  }
  const migrated = migrateLegacy(db);
  const empty = !db.prepare('SELECT 1 FROM entities LIMIT 1').get() && !db.prepare('SELECT 1 FROM documents LIMIT 1').get();
  if (!migrated && empty) writeDiff(db, seed(), { entities: new Map(), documents: new Map() });
  db.prepare('INSERT INTO meta (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value=excluded.value').run('schema_version', '2');
  const auth = createAuth(db);
  auth.purgeExpired();
  const staffAuth = createStaffAuth(db);
  return {
    auth,
    staffAuth,
    copyTo(target) { db.prepare('VACUUM INTO ?').run(target); },
    read() { return readRaw(db).state; },
    mutate(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const { state, previous } = readRaw(db);
        const result = fn(state);
        if (result && typeof result.then === 'function') throw new Error('Las transacciones deben ser sincrónicas');
        writeDiff(db, state, previous);
        db.exec('COMMIT');
        return result;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    replace(state) {
      validateState(state);
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec('DELETE FROM entities');
        db.exec('DELETE FROM documents');
        writeDiff(db, state, { entities: new Map(), documents: new Map() });
        db.exec('COMMIT');
        return state;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    close() { try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {} db.close(); }
  };
}
