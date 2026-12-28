import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dateAR } from '../src/money.mjs';
import { createOffice, emptyOffice } from '../src/office.mjs';
import { openStore, validateState } from '../src/store.mjs';
import { withServer } from './support/server.mjs';

const PERSON = { name: 'Marta Roldán', phone: '+54 9 351 123-4567' };
const PASSWORD = 'tres gatos verdes';
function withFolder(run) {
  const folder = mkdtempSync(join(tmpdir(), 'consorcio-oficina-'));
  try { return run(join(folder, 'datos', 'oficina.sqlite')); } finally { rmSync(folder, { recursive: true, force: true }); }
}
const command = (...args) => spawnSync(process.execPath, ['scripts/office.mjs', ...args], { encoding: 'utf8' });

test('una oficina vacía solo tiene a quien administra', () => {
  const state = validateState(emptyOffice(PERSON));
  const filled = Object.entries(state).filter(([, value]) => Array.isArray(value) && value.length).map(([key]) => key);
  assert.deepEqual(filled.sort(), ['audit', 'staff']);
  assert.deepEqual(state.staff, [{ id: 'staff_1', name: 'Marta Roldán', phone: '5493511234567', role: 'admin', active: true }]);
  assert.throws(() => emptyOffice({ ...PERSON, name: ' ' }), /nombre/); assert.throws(() => emptyOffice({ ...PERSON, phone: '123' }), /WhatsApp/);
});

test('el comando crea la base con su código, sigue vacía al reabrirla y no pisa una existente', () => withFolder(path => {
  const args = ['--nombre', PERSON.name, '--whatsapp', PERSON.phone, '--db', path];
  const created = command(...args); assert.equal(created.status, 0, created.stderr);
  const code = /: ([A-Z2-9]{10})\n/.exec(created.stdout)[1];
  for (let i = 0; i < 2; i++) { const store = openStore(path); try { assert.equal(store.read().units.length, 0); } finally { store.close(); } }
  const refused = command(...args); assert.equal(refused.status, 1); assert.match(refused.stderr, /Ya existe.*\n.*--reemplazar/);
  const store = openStore(path); try { assert.ok(store.staffAuth.redeem(store.read().staff, { code, username: 'marta', password: PASSWORD }), 'el rechazo no anuló el código'); } finally { store.close(); }
  assert.equal(command('--db', path).status, 1); assert.equal(command(...args, '--otra').status, 1);
}));

test('reemplazar guarda la base anterior, quita sus cuentas y exige la app cerrada', () => withFolder(path => {
  let store = openStore(path); const { staff } = store.read(); store.staffAuth.redeem(staff, { code: store.staffAuth.invite(staff[0]).code, username: 'vieja', password: PASSWORD }); store.auth.setPin('3001', '482915');
  assert.throws(() => createOffice(path, { ...PERSON, replace: true }), /abierta/); assert.equal(store.read().units.length, 6); store.close();
  const { previous, code } = createOffice(path, { ...PERSON, replace: true });
  store = openStore(path);
  try {
    assert.equal(store.read().units.length, 0); assert.equal(store.staffAuth.enabled(), false); assert.equal(store.auth.hasPin('3001'), false);
    assert.ok(store.staffAuth.redeem(store.read().staff, { code, username: 'marta', password: PASSWORD }));
  } finally { store.close(); }
  store = openStore(previous); try { assert.equal(store.read().units.length, 6); } finally { store.close(); }
  assert.ok(!readdirSync(join(path, '..')).some(name => name.includes('nueva') || name.includes('incoming')));
  assert.ok(existsSync(previous));
}));

test('desde cero se llega a la primera boleta', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'consorcio-oficina-')); const path = join(folder, 'oficina.sqlite');
  try {
    const { code } = createOffice(path, PERSON); const inDays = n => dateAR(new Date(Date.now() + n * 86400000)); const period = inDays(0).slice(0, 7);
    await withServer(async ({ call }) => {
      const entered = await call('/api/access/redeem', { method: 'POST', body: { code, username: 'marta', password: PASSWORD } });
      const headers = { Cookie: entered.setCookie[0].split(';')[0] };
      const post = async (route, body) => { const r = await call(route, { method: 'POST', body, headers }); assert.ok(r.status < 300, `${route}: ${r.text}`); return r.json; };
      const empty = (await call('/api/state', { headers })).json; assert.equal(empty.units.length, 0); assert.equal(empty.settings.office, true);
      await post('/api/buildings', { id: '50', name: 'Edificio Sol', address: 'Belgrano 100', bankAccount: 'cuenta-sol', bankAlias: 'edificio.sol', surcharge: '2' });
      for (const [unit, share] of [['01', '60'], ['02', '40']]) await post('/api/units', { buildingId: '50', code: unit, name: `Depto ${unit}`, owner: 'Titular', phone: '5493510000000', email: 'titular@example.com', share, transferAlias: `sol.${unit}` });
      await post('/api/adjustments', { unitId: '5001', amount: '1500', description: 'Saldo al empezar a usar el sistema' });
      await post('/api/expenses', { buildingId: '50', period, category: 'servicios', description: 'Luz', supplier: 'Empresa', receipt: '', amount: '100000' });
      await post('/api/liquidations/issue', { buildingId: '50', period, due1: inDays(10), due2: inDays(20) });
      const invoice = (await call('/api/state', { headers })).json.invoices.find(x => x.unitId === '5001');
      assert.equal(invoice.previousBalanceCents, 150000); assert.equal(invoice.currentCents, 6000000);
      const pdf = await call(`/api/invoices/${invoice.id}.pdf`, { headers }); assert.equal(pdf.status, 200); assert.match(pdf.text, /^%PDF/);
    }, { DATABASE_PATH: path });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
