import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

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
    appointments: [], outbox: [], inbox: [], sessions: [], audit: [], settings: { employeeGroupName: 'Oficina · Consorcios', groupMode: 'manual', matchMode: 'review', timezone: 'America/Argentina/Cordoba', slotMinutes: 30 }
  };
}

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)');
  if (!db.prepare('SELECT id FROM state WHERE id=1').get()) db.prepare('INSERT INTO state VALUES(1,?)').run(JSON.stringify(seed()));
  return {
    read() { return JSON.parse(db.prepare('SELECT data FROM state WHERE id=1').get().data); },
    mutate(fn) {
      db.exec('BEGIN IMMEDIATE');
      try { const state = this.read(); const result = fn(state); if (result && typeof result.then === 'function') throw new Error('Las transacciones deben ser sincrónicas'); db.prepare('UPDATE state SET data=? WHERE id=1').run(JSON.stringify(state)); db.exec('COMMIT'); return result; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    close() { try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {} db.close(); }
  };
}
