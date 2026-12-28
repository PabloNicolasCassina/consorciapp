import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, validateState } from '../src/store.mjs';
import * as d from '../src/domain.mjs';
import { dateAR } from '../src/money.mjs';
import { integrationStatus } from '../src/integrations.mjs';
import { PORTAL_ACCESS, presentationEnv, presentationState, preparePresentation, withClock } from '../src/presentation.mjs';

const MOMENTS = ['2026-12-28T15:00:00Z', '2027-01-01T03:30:00Z', '2027-03-31T23:00:00Z', '2027-03-01T15:00:00Z', '2028-02-29T15:00:00Z', '2026-07-15T02:00:00Z'];
const each = run => { for (const moment of MOMENTS) { const now = new Date(moment); withClock(now, () => run(presentationState(now), now, moment)); } };
const inTemp = run => { const folder = mkdtempSync(join(tmpdir(), 'consorcio-demo-')); try { return run(folder); } finally { rmSync(folder, { recursive: true, force: true }); } };

test('el reloj simulado se restaura aunque falle la función', () => {
  const real = Date;
  assert.equal(withClock(new Date('2020-01-02T12:00:00Z'), () => dateAR()), '2020-01-02');
  assert.throws(() => withClock(new Date('2020-01-02T12:00:00Z'), () => { throw new Error('x'); }), /x/);
  assert.equal(Date, real);
});

test('la presentación tiene dos consorcios completos y participación del 100%', () => {
  each(s => {
    validateState(s);
    assert.ok(s.units.length >= 20);
    for (const b of s.buildings) assert.equal(s.units.filter(u => u.buildingId === b.id).reduce((n, u) => n + u.shareBps, 0), 10000);
    assert.ok(new Set(s.providers.map(p => p.specialty)).size >= 5);
    assert.ok(s.units.every(u => u.email.endsWith('@example.com')), 'solo correos ficticios');
  });
});

test('el historial no tiene fechas futuras, salvo vencimientos y agenda', () => {
  each((s, now, moment) => {
    const today = dateAR(now), instant = now.toISOString();
    for (const x of [...s.ledger, ...s.payments, ...s.paymentNotices]) assert.ok(x.date <= today, `${moment} ${x.date}`);
    for (const name of ['claims', 'audit', 'approvals', 'expenses', 'invoices', 'outbox', 'appointments', 'paymentNotices']) {
      for (const x of s[name]) for (const key of ['at', 'createdAt', 'updatedAt', 'issuedAt', 'decidedAt', 'sentAt']) if (x[key]) assert.ok(x[key] <= instant, `${moment} ${name}.${key} ${x[key]}`);
    }
    assert.deepEqual(s.audit.map(x => x.at), s.audit.map(x => x.at).sort(), 'la actividad está en orden');
    assert.ok(s.appointments.length && s.appointments.every(a => a.start > instant || new Date(a.start) > now));
    assert.ok(s.approvals.some(a => a.status === 'pending' && a.expiresAt > instant), 'hay algo para autorizar');
  });
});

test('hay morosos, cuentas al día e historial de períodos cerrados', () => {
  each(s => {
    const balances = s.units.map(u => d.balance(s, u.id));
    assert.ok(balances.some(b => b === 0) && balances.some(b => b > 0));
    const [oldest] = [...s.units].sort((a, b) => d.balance(s, b.id) - d.balance(s, a.id));
    const invoice = s.invoices.filter(i => i.unitId === oldest.id).at(-1);
    assert.ok(d.balance(s, oldest.id) > invoice.currentCents * 2, 'alguien debe varios períodos');
    for (const b of s.buildings) assert.ok(s.periods.filter(p => p.buildingId === b.id && p.status === 'closed').length >= 3);
    assert.ok(s.ledger.some(l => l.type === 'surcharge'));
    assert.deepEqual([...new Set(s.claims.map(c => c.status))].sort(), ['en_atencion', 'esperando_cliente', 'nuevo', 'pendiente_autorizacion', 'resuelto']);
  });
});

test('el recorrido en vivo funciona entero cualquier día: importar, conciliar, cerrar y liquidar', () => {
  each((s, now, moment) => {
    const today = dateAR(now);
    const imported = d.importPayments(s, { buildingId: '30', csv: s.settings.presentation.statement }, 'staff_2');
    assert.ok(imported.imported >= 7 && imported.ignored === 1 && imported.duplicates === 0, moment);
    assert.ok(d.reconcileExact(s, '30', 'staff_2').posted >= 5);
    const pending = s.payments.filter(p => p.status === 'pending');
    assert.deepEqual(pending.map(p => p.confidence).sort(), ['review', 'unidentified', 'unidentified']);
    for (const p of pending) {
      if (/Banco/.test(p.payer)) d.discardPayment(s, { id: p.id, reason: 'Intereses acreditados por el banco' }, 'staff_2');
      else d.postPayment(s, p.id, p.candidates[0] || '3004', 'staff_2');
    }
    const open = s.periods.find(p => p.buildingId === '30' && p.status === 'issued');
    d.closePeriod(s, open.id, 'staff_2');
    const [year, month] = today.split('-').map(Number);
    const previous = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
    const inDays = n => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
    d.issueLiquidation(s, { buildingId: '30', period: previous, due1: inDays(10), due2: inDays(20) }, 'staff_2');
    assert.equal(s.invoices.filter(i => i.buildingId === '30' && i.period === previous).length, 12);
  });
});

test('ningún envío a Trello queda pendiente y los demás son pocos', () => {
  each(s => {
    assert.ok(!s.outbox.some(o => o.type === 'trello' && o.status === 'queued'));
    assert.ok(!s.claims.some(c => c.trelloId || c.trelloUrl));
    assert.ok(s.outbox.filter(o => o.status === 'queued').length <= 5);
  });
});

test('el entorno de presentación apaga todo servicio externo aunque .env lo active', () => {
  inTemp(folder => {
    const names = ['INTEGRATIONS_MODE', 'AUTO_DISPATCH', 'TRELLO_MODE', 'TRELLO_AUTO_DISPATCH'];
    const secrets = ['TRELLO_KEY', 'TRELLO_TOKEN', 'TRELLO_LIST_ID', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN', 'GOOGLE_CALENDAR_ID', 'WHATSAPP_TOKEN', 'WHATSAPP_PHONE_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'];
    const file = join(folder, 'env');
    writeFileSync(file, [`INTEGRATIONS_MODE=live`, 'AUTO_DISPATCH=true', 'TRELLO_MODE=live', 'TRELLO_AUTO_DISPATCH=true', 'DATABASE_PATH=/real.sqlite', ...secrets.map(x => `${x}=real`)].join('\n'));
    // Same mechanism the server uses to read .env, in a clean process.
    const child = spawnSync(process.execPath, ['-e', 'process.loadEnvFile(process.argv[1]);console.log(JSON.stringify(process.env))', file], { env: { PATH: process.env.PATH, ...presentationEnv({ path: '/demo.sqlite', port: 1 }) }, encoding: 'utf8' });
    const env = JSON.parse(child.stdout);
    assert.deepEqual(names.map(x => env[x]), ['demo', 'false', 'demo', 'false']);
    for (const name of secrets) assert.equal(env[name], '', name);
    assert.equal(env.DATABASE_PATH, '/demo.sqlite');
    const status = integrationStatus(env);
    assert.deepEqual([status.mode, status.trelloMode, status.trelloAutoDispatch, status.trello, status.gmail, status.whatsapp], ['demo', 'demo', false, false, false, false]);
    assert.equal(presentationEnv({ path: 'x', port: 1 }).AI_PROVIDER, undefined);
    assert.equal(presentationEnv({ path: 'x', port: 1, ai: false }).AI_PROVIDER, 'demo');
  });
});

test('preparar de nuevo reinicia los datos, y continuar los conserva', () => {
  inTemp(folder => {
    const path = join(folder, 'presentacion.sqlite');
    const edit = () => { const store = openStore(path); store.mutate(s => { s.settings.employeeGroupName = 'Cambiado'; }); store.close(); };
    const group = () => { const store = openStore(path); try { return store.read().settings.employeeGroupName; } finally { store.close(); } };
    preparePresentation(path);
    edit(); preparePresentation(path, { keep: true }); assert.equal(group(), 'Cambiado');
    preparePresentation(path); assert.notEqual(group(), 'Cambiado');
    const store = openStore(path);
    try { store.auth.verifyPin(PORTAL_ACCESS.unitId, PORTAL_ACCESS.pin); assert.throws(() => store.auth.verifyPin(PORTAL_ACCESS.unitId, '000000')); } finally { store.close(); }
  });
});

test('nunca reemplaza una base que no sea de presentación', () => {
  inTemp(folder => {
    const path = join(folder, 'consorcio.sqlite');
    const store = openStore(path); store.mutate(s => { s.settings.employeeGroupName = 'Oficina real'; }); store.close();
    for (const keep of [true, false]) assert.throws(() => preparePresentation(path, { keep }), /no es de presentación/);
    assert.ok(existsSync(path));
    const again = openStore(path); try { assert.equal(again.read().settings.employeeGroupName, 'Oficina real'); } finally { again.close(); }
  });
});
