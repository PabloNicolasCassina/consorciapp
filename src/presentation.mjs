import { existsSync, rmSync } from 'node:fs';
import { openStore, seed } from './store.mjs';
import * as d from './domain.mjs';
import { dateAR } from './money.mjs';

const ADMIN = 'staff_1', ACCOUNTANT = 'staff_2', OPERATOR = 'staff_3';
const DAY = 86400000;
// Fictional resident, so the portal can be shown without issuing a code first.
export const PORTAL_ACCESS = { unitId: '3005', pin: '482915' };

// The history is produced by the real rules, each step on its own date, so balances,
// surcharges and closings are always consistent. Only for synchronous generation.
export function withClock(instant, run) {
  const RealDate = globalThis.Date; const fixed = instant.getTime();
  globalThis.Date = class extends RealDate {
    constructor(...args) { if (args.length) super(...args); else super(fixed); }
    static now() { return fixed; }
  };
  try { return run(); } finally { globalThis.Date = RealDate; }
}

const BUILDINGS = [
  { id: '30', name: 'Porres', address: 'Av. Colón 1234 · Córdoba', bankAccount: 'porres-demo', bankAlias: 'consorcio.porres.demo', surchargeBps: 200 },
  { id: '40', name: 'Torre Norte', address: 'San Martín 850 · Córdoba', bankAccount: 'norte-demo', bankAlias: 'torre.norte.demo', surchargeBps: 300 },
];
// [owner, share in basis points, payment habit]
const RESIDENTS = {
  30: [['Lucía Gómez', 800, 'puntual'], ['Martín Suárez', 800, 'puntual'], ['Ana Torres', 800, 'tarde'], ['Pedro López', 1000, 'puntual'], ['Carla Benítez', 800, 'parcial'], ['Jorge Medina', 800, 'puntual'], ['Raúl Ferreyra', 800, 'moroso'], ['Silvia Ponce', 1000, 'puntual'], ['Nicolás Vera', 800, 'tarde'], ['Elena Rivas', 800, 'puntual'], ['Hugo Molina', 800, 'puntual'], ['Paula Castro', 800, 'puntual']],
  40: [['Sofía Ruiz', 1000, 'puntual'], ['Diego Díaz', 1500, 'puntual'], ['Marta Quiroga', 1000, 'tarde'], ['Luis Herrera', 1500, 'puntual'], ['Inés Acosta', 1000, 'puntual'], ['Tomás Ledesma', 1500, 'moroso'], ['Rosa Funes', 1000, 'puntual'], ['Bruno Paz', 1500, 'puntual']],
};
// [category, description, supplier, monthly pesos]
const MONTHLY = {
  30: [['sueldos', 'Sueldo y cargas del encargado', '', 980000], ['servicios', 'Luz de espacios comunes', 'Distribuidora eléctrica', 186000], ['servicios', 'Agua', 'Servicio de agua', 142000], ['abonos', 'Abono de ascensores', 'Ascensores del Centro', 165000], ['limpieza', 'Artículos de limpieza', 'Limpieza Express', 58000], ['seguros', 'Seguro integral del edificio', 'Aseguradora Demo', 124000], ['administracion', 'Honorarios de administración', '', 210000], ['bancarios', 'Mantenimiento de cuenta', 'Banco Demo', 18500]],
  40: [['limpieza', 'Servicio de limpieza', 'Limpieza Express', 320000], ['servicios', 'Luz de espacios comunes', 'Distribuidora eléctrica', 97000], ['abonos', 'Abono de ascensores', 'Ascensores del Centro', 148000], ['seguros', 'Seguro integral del edificio', 'Aseguradora Demo', 88000], ['administracion', 'Honorarios de administración', '', 150000]],
};
const REPAIRS = [['Reparación de bomba de agua', 'Hidráulica Sur', 215000], ['Cambio de luces del palier', 'Marta Luna', 64000], ['Pintura del hall de entrada', 'Pinturas del Sur', 340000], ['Destapación de desagües', 'Juan Pérez', 92000], ['Arreglo del portón de cochera', 'Cerrajería 24', 118000]];
const PROVIDERS = [['Juan Pérez', 'Plomería', '5493514444401', true], ['Marta Luna', 'Electricidad', '5493514444402', true], ['Gas Seguro', 'Gas', '5493514444403', false], ['Ascensores del Centro', 'Ascensores', '5493514444404', true], ['Cerrajería 24', 'Cerrajería', '5493514444405', true], ['Pinturas del Sur', 'Albañilería y pintura', '5493514444406', false]];

const pesos = amount => (amount / 100).toFixed(2);
// `back` months before the month of `today`, as YYYY-MM.
function monthsAgo(today, back) {
  const [year, month] = today.split('-').map(Number); const index = year * 12 + month - 1 - back;
  return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`;
}
const at = (month, day, hour = 13) => new Date(`${month}-${String(day).padStart(2, '0')}T${hour}:00:00Z`);
const csvOf = rows => ['id;fecha;importe;pagador;identificador;alias;referencia', ...rows.map(row => row.join(';'))].join('\n');

function baseState() {
  const s = { ...seed(), buildings: structuredClone(BUILDINGS), providers: [], claims: [], approvals: [], periods: [], invoices: [], ledger: [] };
  s.units = BUILDINGS.flatMap(({ id }) => RESIDENTS[id].map(([owner, shareBps], i) => {
    const code = String(i + 1).padStart(2, '0'); const name = id === '30' ? 'porres' : 'norte';
    return { id: id + code, buildingId: id, code, name: `Departamento ${i + 1}`, owner, email: `${name}${code}@example.com`, phone: `549351000${id}${code}`, transferAlias: `${name}.unidad${code}.demo`, aliasVerified: false, shareBps, payerId: `${name.toUpperCase()}-DEMO-${code}` };
  }));
  return s;
}

function loadExpenses(s, buildingId, period, step, clock) {
  const rows = [...MONTHLY[buildingId], ['mantenimiento', ...REPAIRS[(step + (buildingId === '40' ? 2 : 0)) % REPAIRS.length]]];
  withClock(clock, () => rows.forEach(([category, description, supplier, amount], i) => d.addExpense(s, {
    buildingId, period, category, description, supplier, amount: String(Math.round(amount * (1 + step * 0.025))),
    receipt: supplier ? `FC-B 0003-${String(Number(buildingId) * 1000 + step * 20 + i).padStart(8, '0')}` : '',
  }, ACCOUNTANT)));
}

function payment(s, invoice, habit, month) {
  const unit = s.units.find(u => u.id === invoice.unitId); const n = Number(unit.code);
  const late = habit === 'tarde';
  const amount = habit === 'parcial' ? Math.round(invoice.totalCents * 0.6 / 100) * 100 : late ? invoice.secondCents : invoice.totalCents;
  const date = `${month}-${String(late ? 13 + n % 5 : 5 + n % 5).padStart(2, '0')}`;
  return { unit, amount, row: [`TR-${month.replace('-', '')}-${unit.id}`, date, pesos(amount), unit.owner, unit.payerId, '', `Expensas ${invoice.period}`] };
}
function collect(s, buildingId, payments, clock) {
  withClock(clock, () => {
    d.importPayments(s, { buildingId, csv: csvOf(payments.map(p => p.row)) }, ACCOUNTANT);
    d.reconcileExact(s, buildingId, ACCOUNTANT);
  });
}

// Expenses are billed the month after: due on days 10 and 20, closed on day 25.
function pastPeriod(s, buildingId, period, month, step, { payers, close }) {
  loadExpenses(s, buildingId, period, step, at(month, 1));
  withClock(at(month, 2), () => d.issueLiquidation(s, { buildingId, period, due1: `${month}-10`, due2: `${month}-20` }, ACCOUNTANT));
  const invoices = s.invoices.filter(x => x.buildingId === buildingId && x.period === period);
  const habits = Object.fromEntries(RESIDENTS[buildingId].map(([, , habit], i) => [`${buildingId}${String(i + 1).padStart(2, '0')}`, habit]));
  const all = invoices.filter(x => x.totalCents > 0 && (habits[x.unitId] !== 'moroso' || step === 0)).map(x => payment(s, x, habits[x.unitId], month));
  collect(s, buildingId, all.filter(p => !payers || payers.includes(p.unit.id)), at(month, 22));
  if (close) withClock(at(month, 25), () => d.closePeriod(s, `${buildingId}:${period}`, ACCOUNTANT));
  return all;
}

// The live demo imports this: exact matches, one to confirm, one rounded, bank interest and a fee.
function liveStatement(payments, month) {
  const rows = payments.map(({ unit, amount, row }) => {
    const [id, date, value, owner, payerId, alias, reference] = row;
    if (unit.id === '3010') return [id, date, value, owner, '', alias, reference];
    if (unit.id === '3004') return [id, date, pesos(Math.floor(amount / 100000) * 100000), 'Transferencia inmediata', '', alias, ''];
    return [id, date, value, owner, payerId, alias, reference];
  });
  const compact = month.replace('-', '');
  return csvOf([...rows, [`INT-${compact}`, `${month}-19`, '1250.00', 'Banco Demo', '', '', 'Intereses'], [`COM-${compact}`, `${month}-19`, '-2500.00', 'Banco Demo', '', '', 'Comisión']]);
}

function loadClaims(s, now) {
  const ago = (days, run) => withClock(new Date(now.getTime() - days * DAY), run);
  const claim = (days, unitId, channel, title, text) => ago(days, () => d.createClaim(s, { unitId, channel, title, text }, channel === 'office' ? OPERATOR : `cliente:${unitId}`).claim.id);
  const update = (days, id, input) => ago(days, () => d.updateClaim(s, id, input, OPERATOR));
  const contact = (days, id) => {
    const approval = ago(days, () => d.requestApproval(s, id, d.suggestProvider(s, s.claims.find(c => c.id === id)).providerId, OPERATOR));
    ago(days - 0.1, () => d.decideApproval(s, approval.id, 'approve', ADMIN));
  };
  const tap = claim(24, '3002', 'portal', 'Canilla de la cocina que gotea', 'La canilla de la cocina gotea todo el día y ya cambié el cuerito.');
  contact(23, tap); update(20, tap, { status: 'resuelto', assignee: OPERATOR });
  const light = claim(18, '4002', 'whatsapp', 'Sin luz en el palier', 'No hay luz en el palier del tercer piso desde anoche.');
  contact(17.5, light); update(15, light, { status: 'resuelto', assignee: OPERATOR });
  const gas = claim(14, '4001', 'whatsapp', 'Olor a gas en la cocina', 'Hay olor a gas en la cocina, cerré la llave general.');
  update(13.9, gas, { status: 'en_atencion', assignee: ADMIN }); update(12, gas, { status: 'resuelto' });
  const question = claim(11, '3005', 'gmail', 'Consulta sobre el saldo anterior', 'Quiero entender el saldo anterior que figura en mi boleta.');
  update(10, question, { status: 'esperando_cliente', assignee: ACCOUNTANT });
  const lock = claim(8, '3008', 'whatsapp', 'Cerradura de entrada trabada', 'La cerradura de la puerta de entrada se traba y cuesta abrirla.');
  contact(7, lock); update(6.5, lock, { assignee: OPERATOR });
  const damp = claim(5, '4005', 'office', 'Humedad en el pasillo', 'Mancha de humedad en la pared del pasillo del segundo piso.');
  update(4, damp, { status: 'en_atencion', assignee: OPERATOR });
  const lift = claim(3, '3011', 'whatsapp', 'El ascensor se detiene entre pisos', 'El ascensor se detuvo dos veces entre el segundo y el tercer piso.');
  update(2.9, lift, { priority: 'alta' });
  claim(1, '4004', 'portal', 'Portón de la cochera con ruido', 'El portón de la cochera hace ruido y tarda en cerrar.');
  claim(0.08, '3009', 'whatsapp', 'Filtración en el techo del baño', 'Hay una filtración en el techo del baño, cae agua sobre el piso.');
  withClock(now, () => { d.bookAppointment(s, { claimId: lock, start: d.localSlots(s)[2].start }, OPERATOR); d.bookAppointment(s, { claimId: damp, start: d.localSlots(s)[7].start }, OPERATOR); });
}

// Past deliveries are shown as handled. Trello items never stay queued.
function settleOutbox(s, now) {
  const recent = new Date(now.getTime() - DAY).toISOString();
  const latest = new Map(s.outbox.filter(o => o.type === 'trello').map(o => [o.payload.claimId, o]));
  s.outbox = s.outbox.filter(o => o.type !== 'trello' || latest.get(o.payload.claimId) === o);
  for (const o of s.outbox) {
    if (o.type !== 'trello' && o.createdAt > recent) continue;
    o.status = o.type === 'employee_group' ? 'manual' : 'simulated';
    if (o.status === 'simulated') o.sentAt = o.createdAt;
  }
}

export function presentationState(now = new Date()) {
  const today = dateAR(now); const month = back => monthsAgo(today, back);
  const s = baseState();
  withClock(at(month(5), 1), () => PROVIDERS.forEach(([name, specialty, phone, consent]) => d.addProvider(s, { name, specialty, phone, consent }, ADMIN)));

  // Porres: the last period is past due with part of the payments still to import,
  // and the following expenses are ready, so it can be closed and billed live.
  for (const back of [5, 4, 3]) pastPeriod(s, '30', month(back), month(back - 1), 5 - back, { close: true });
  const paid = ['3001', '3002', '3006', '3008'];
  const payments = pastPeriod(s, '30', month(2), month(1), 3, { payers: paid, close: false });
  const statement = liveStatement(payments.filter(p => !paid.includes(p.unit.id)), month(1));
  const thisMonth = new Date(Math.min(now.getTime(), at(month(0), 1).getTime()));
  loadExpenses(s, '30', month(1), 4, thisMonth);

  // Torre Norte: already billed this month, not yet due.
  for (const back of [5, 4, 3, 2]) pastPeriod(s, '40', month(back), month(back - 1), 5 - back, { close: true });
  loadExpenses(s, '40', month(1), 4, thisMonth);
  const inDays = n => dateAR(new Date(now.getTime() + n * DAY));
  withClock(thisMonth, () => d.issueLiquidation(s, { buildingId: '40', period: month(1), due1: inDays(7), due2: inDays(17) }, ACCOUNTANT));
  const current = s.invoices.filter(x => x.period === month(1) && ['4001', '4004'].includes(x.unitId)).map(x => payment(s, x, 'puntual', month(0)));
  for (const p of current) p.row[1] = today;
  collect(s, '40', current, now);

  const waiting = payments.find(p => p.unit.id === '3010');
  withClock(new Date(now.getTime() - DAY / 24), () => d.notifyPayment(s, { unitId: '3010', amount: pesos(waiting.amount), date: waiting.row[1], reference: waiting.row[0] }, 'portal:3010'));
  loadClaims(s, now); settleOutbox(s, now);
  const byTime = key => (a, b) => a[key].localeCompare(b[key]);
  s.audit.sort(byTime('at')); s.outbox.sort(byTime('createdAt'));
  s.settings.presentation = { createdAt: now.toISOString(), statement };
  return s;
}

// Preset values win over .env, including the empty ones, so no real account is reachable.
export function presentationEnv({ path, port, ai = true }) {
  const blank = ['TRELLO_KEY', 'TRELLO_TOKEN', 'TRELLO_LIST_ID', 'TRELLO_BOARD_ID', 'TRELLO_LIST_IDS', 'TRELLO_PRIORITY_LABEL_IDS', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN', 'GOOGLE_CALENDAR_ID', 'GMAIL_STATEMENT_BUILDING_ID', 'WHATSAPP_TOKEN', 'WHATSAPP_PHONE_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'];
  return {
    ...Object.fromEntries(blank.map(name => [name, ''])),
    INTEGRATIONS_MODE: 'demo', AUTO_DISPATCH: 'false', AUTO_BACKUP: 'false', TRELLO_MODE: 'demo', TRELLO_AUTO_DISPATCH: 'false',
    DATABASE_PATH: path, PORT: String(port), ...(ai ? {} : { AI_PROVIDER: 'demo' }),
  };
}

export function preparePresentation(path, { keep = false, now = new Date() } = {}) {
  if (existsSync(path)) {
    const current = openStore(path); let ours;
    try { ours = !!current.read().settings.presentation; } finally { current.close(); }
    if (!ours) throw new Error(`La base ${path} no es de presentación: no se modifica`);
    if (keep) return false;
    for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
  }
  const store = openStore(path);
  try { store.replace(presentationState(now)); store.auth.setPin(PORTAL_ACCESS.unitId, PORTAL_ACCESS.pin); } finally { store.close(); }
  return true;
}
