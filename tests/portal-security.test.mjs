import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore, validateState, audit } from '../src/store.mjs';
import { portalState, portalClaim, portalNotice } from '../src/portal.mjs';
import { balance, createClaim } from '../src/domain.mjs';

const folder = () => mkdtempSync(join(tmpdir(), 'consorcio-sec-'));
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// S1: exact messages the vecino sees, including after the failure lockout.
test('S1: el vecino ve el mensaje exacto al reusar, vencer o bloquear su código', () => {
  const store = openStore(':memory:');
  try {
    const { code } = store.auth.issueCode('3001');
    assert.equal(store.auth.redeemCode('3001', code.toLowerCase()), true);
    assert.throws(() => store.auth.redeemCode('3001', code), { message: 'Ese código ya fue usado. Pedí uno nuevo a la administración.' });
    const nuevo = store.auth.issueCode('3001');
    for (let intento = 0; intento < 5; intento++) assert.throws(() => store.auth.redeemCode('3001', 'ZZZZZZZZZZ'), { message: 'Código inválido o vencido' });
    assert.throws(() => store.auth.redeemCode('3001', nuevo.code), { message: 'Demasiados intentos fallidos. Esperá dos minutos y volvé a intentar.' });
    const despues = store.auth.issueCode('3001');
    assert.equal(store.auth.redeemCode('3001', despues.code), true);
    const vencido = store.auth.issueCode('3001', { minutes: -1 });
    assert.throws(() => store.auth.redeemCode('3001', vencido.code), { message: 'El código venció. Pedí uno nuevo a la administración.' });
  } finally { store.close(); }
});

// S1: a code only opens its own unit.
test('S1: el código de una unidad no abre otra y el intento cuenta para la unidad pedida', () => {
  const store = openStore(':memory:');
  try {
    const { code } = store.auth.issueCode('3002');
    assert.throws(() => store.auth.redeemCode('3001', code), { message: 'Código inválido o vencido' });
    assert.equal(store.auth.redeemCode('3002', code), true);
  } finally { store.close(); }
});

// S1: a wrong guess can never destroy the legitimate code.
test('S1: el bloqueo por intentos es temporal y no anula el código vigente', () => {
  const store = openStore(':memory:');
  try {
    const { code } = store.auth.issueCode('3001');
    for (let intento = 0; intento < 5; intento++) assert.throws(() => store.auth.redeemCode('3001', 'ZZZZZZZZZZ'), /inválido/);
    assert.throws(() => store.auth.redeemCode('3001', code), /Demasiados intentos/);
    const nuevo = store.auth.issueCode('3001');
    assert.equal(store.auth.redeemCode('3001', nuevo.code), true);
  } finally { store.close(); }
});

// S2: the session is independent, expires, can be closed, and only its digest is stored.
test('S2: la sesión se guarda hasheada, vence y se puede cerrar', () => {
  const dir = folder(); const path = join(dir, 's.db');
  try {
    let store = openStore(path);
    const { token } = store.auth.openSession('3001');
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(store.auth.sessionFrom(token).unitId, '3001');
    assert.equal(store.auth.closeSession(token), true);
    assert.equal(store.auth.sessionFrom(token), null);
    assert.equal(store.auth.closeSession(token), false);
    assert.equal(store.auth.sessionFrom(''), null);
    assert.equal(store.auth.sessionFrom('x'.repeat(43)), null);
    const vencida = store.auth.openSession('3001', { hours: -1 });
    assert.equal(store.auth.sessionFrom(vencida.token), null);
    assert.ok(!JSON.stringify(store.read()).includes(token));
    store.close();
    const db = new DatabaseSync(path, { readOnly: true });
    const stored = db.prepare('SELECT token_hash FROM auth_sessions').all().map(row => row.token_hash);
    db.close();
    assert.ok(stored.length >= 1 && stored.every(hash => /^[a-f0-9]{64}$/.test(hash) && hash !== token));
    store = openStore(path);
    try {
      assert.equal(store.auth.sessionFrom(token), null);
      assert.equal(store.auth.sessionFrom(vencida.token), null);
    } finally { store.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// S2/S5: the portal payload never carries office state.
test('S2/S5: el portal no expone colecciones de oficina ni identificadores ajenos', () => {
  const store = openStore(':memory:');
  try {
    store.mutate(s => {
      createClaim(s, { unitId: '3003', channel: 'office', text: 'Reclamo de otra unidad que no debe verse' }, 'staff_1');
      audit(s, 'Evento de oficina', 'detalle interno', 'staff_1');
    });
    const own = portalState(store.read(), '4002');
    assert.deepEqual(Object.keys(own).sort(), ['balance', 'claims', 'entries', 'invoices', 'notices', 'unit']);
    const text = JSON.stringify(own);
    for (const leaked of ['3003', 'approvedBy', 'approvals', 'outbox', 'staff_1', 'provider_1', 'payerId']) assert.ok(!text.includes(leaked), `no debe filtrar ${leaked}`);
  } finally { store.close(); }
});

// S4/S5: the unit always comes from the caller's session, never from the body.
test('S4/S5: un reclamo con unitId y claimId ajenos se crea en la unidad de la sesión', () => {
  const store = openStore(':memory:');
  try {
    const foreign = store.mutate(s => createClaim(s, { unitId: '3002', channel: 'office', text: 'Reclamo previo de la unidad 3002' }, 'staff_1').claim);
    const created = portalClaim(store, '3001', { unitId: '3002', claimId: foreign.id, capacity: 'admin', status: 'resuelto', text: 'Texto del vecino que intenta escribir en otra unidad' });
    const state = store.read();
    const claim = state.claims.find(c => c.id === created.id);
    assert.equal(claim.unitId, '3001');
    assert.equal(claim.channel, 'portal');
    assert.equal(claim.status, 'nuevo');
    assert.equal(state.claims.find(c => c.id === foreign.id).messages.length, 1);
  } finally { store.close(); }
});

// S5: the notice ignores a foreign unitId and cannot become an office action.
test('S5: un aviso con unitId ajeno queda en la unidad de la sesión', () => {
  const store = openStore(':memory:');
  try {
    const notice = portalNotice(store, '3001', { unitId: '3002', amount: '5.000,00', date: '2026-10-05', status: 'posted', channel: 'office' });
    const state = store.read();
    const stored = state.paymentNotices.find(n => n.id === notice.id);
    assert.equal(stored.unitId, '3001');
    assert.equal(stored.status, 'pending_review');
    assert.equal(stored.channel, 'portal');
  } finally { store.close(); }
});

// S4: rejection borders, with state left byte-identical.
test('S4: importes negativos, malformados y fechas sin formato se rechazan sin tocar el estado', () => {
  const store = openStore(':memory:');
  try {
    const before = sha(store.read());
    const cases = [
      [{ amount: '-500' }, 'Indicá el importe que transferiste'],
      [{ amount: '0,00' }, 'Indicá el importe que transferiste'],
      [{ amount: 'abc' }, 'El importe admite hasta dos decimales'],
      [{}, 'Importe inválido'],
      [{ amount: ['100'] }, 'Importe inválido'],
      [{ amount: '100', date: '2026-1-1' }, 'La fecha del aviso no es válida'],
      [{ amount: '100', date: '2026-13-01' }, 'La fecha del aviso no es válida'],
      [{ amount: '10.000.000.001' }, 'Importe fuera de rango'],
    ];
    for (const [input, message] of cases) assert.throws(() => portalNotice(store, '3001', input), { message });
    assert.equal(sha(store.read()), before);
    const max = portalNotice(store, '3001', { amount: '10.000.000.000', date: '2026-10-05' });
    assert.equal(max.amount, 1000000000000);
  } finally { store.close(); }
});

// S4: a notice never becomes money, and unit+amount+date is idempotent.
test('S4: el aviso no crea pagos ni asientos y es idempotente por unidad, importe y fecha', () => {
  const store = openStore(':memory:');
  try {
    const before = store.read();
    const first = portalNotice(store, '3001', { amount: '12.345,67', date: '2026-10-07', reference: 'OP-1' });
    const second = portalNotice(store, '3001', { amount: '12.345,67', date: '2026-10-07', reference: 'OP-2' });
    const after = store.read();
    assert.equal(first.id, second.id);
    assert.equal(after.paymentNotices.length, 1);
    assert.deepEqual(after.payments, before.payments);
    assert.deepEqual(after.ledger, before.ledger);
    assert.equal(balance(after, '3001'), balance(before, '3001'));
    assert.ok(!after.audit.some(event => /OP-2/.test(event.detail)));
  } finally { store.close(); }
});

// S7: auth data never travels in the state document; old backups still validate.
test('S7: códigos y sesiones no viajan en el estado y un respaldo anterior se normaliza', () => {
  const store = openStore(':memory:');
  try {
    const { code } = store.auth.issueCode('3001');
    const { token } = store.auth.openSession('3001');
    const exported = JSON.stringify(store.read());
    assert.ok(!exported.includes(code) && !exported.includes(token));
    assert.ok(!/auth_codes|auth_sessions/.test(exported));
    const previous = structuredClone(store.read());
    delete previous.paymentNotices;
    assert.deepEqual(validateState(previous).paymentNotices, []);
    assert.throws(() => validateState({ ...structuredClone(store.read()), paymentNotices: {} }), /paymentNotices/);
    assert.throws(() => validateState({ ...structuredClone(store.read()), paymentNotices: ['x'] }), /paymentNotices/);
  } finally { store.close(); }
});

// S1/S7: codes and sessions survive a real reopen with the same guarantees.
test('S1/S7: códigos y sesiones sobreviven el cierre de la base y siguen hasheados', () => {
  const dir = folder(); const path = join(dir, 'p.db');
  try {
    let store = openStore(path);
    const { code } = store.auth.issueCode('3001');
    const session = store.auth.openSession('3001');
    store.close();
    store = openStore(path);
    try {
      assert.equal(store.auth.sessionFrom(session.token).unitId, '3001');
      assert.equal(store.auth.redeemCode('3001', code), true);
      assert.throws(() => store.auth.redeemCode('3001', code), /ya fue usado/);
    } finally { store.close(); }
    const db = new DatabaseSync(path, { readOnly: true });
    const row = db.prepare('SELECT code_hash FROM auth_codes WHERE used_at IS NOT NULL').get();
    db.close();
    assert.match(row.code_hash, /^[a-f0-9]{64}$/);
    assert.notEqual(row.code_hash, code);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// S2: purgeExpired never revives a used code or a closed session.
test('S2: purgeExpired no revive un código usado ni una sesión cerrada', () => {
  const store = openStore(':memory:');
  try {
    const { code } = store.auth.issueCode('3001');
    store.auth.redeemCode('3001', code);
    const session = store.auth.openSession('3001');
    store.auth.closeSession(session.token);
    store.auth.purgeExpired();
    assert.throws(() => store.auth.redeemCode('3001', code), /ya fue usado/);
    assert.equal(store.auth.sessionFrom(session.token), null);
  } finally { store.close(); }
});
