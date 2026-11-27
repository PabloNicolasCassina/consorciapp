import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.mjs';
import { prepareReminders, addExpense, issueLiquidation, balance } from '../src/domain.mjs';
import { dispatch, extractStatementCsv, pollStatements } from '../src/integrations.mjs';

const withEnv = async (values, run) => {
  const old = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  try { return await run(); }
  finally { for (const [key, value] of Object.entries(old)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
};

test('los recordatorios cubren solo unidades con saldo y no se duplican en el día', () => {
  const store = openStore('memory:'.replace('memory:', ':memory:'));
  try {
    store.mutate(s => {
      const unit = s.units.find(u => u.id === '3002');
      s.ledger.push({ id: 'ledger_credit', unitId: unit.id, period: '2026-08', type: 'payment', amount: -balance(s, unit.id), description: 'Pago total de prueba', date: '2026-09-05' });
    });
    const first = store.mutate(s => prepareReminders(s, { buildingId: '30' }, 'staff_1'));
    assert.equal(first.queued, 3, 'la unidad sin saldo no genera recordatorio');
    assert.deepEqual(first.units.map(item => item.unitId).sort(), ['3001', '3003', '3004']);
    const item = store.read().outbox.find(o => o.type === 'payment_reminder' && o.payload.unitId === '3001');
    assert.match(item.payload.text, /Expensas 2026-08/);
    assert.match(item.payload.text, /Unidad 3001/);
    assert.match(item.payload.text, /Saldo registrado/);
    assert.match(item.payload.text, /portal del vecino/);
    assert.equal(item.status, 'queued');
    assert.equal(item.payload.to, '5493510000001');
    const second = store.mutate(s => prepareReminders(s, { buildingId: '30' }, 'staff_1'));
    assert.equal(second.queued, 0);
    assert.equal(store.read().outbox.filter(o => o.type === 'payment_reminder').length, 3);
  } finally { store.close(); }
});

test('un recordatorio en modo demo se simula y nunca figura como enviado', async () => {
  const store = openStore(':memory:');
  try {
    const out = store.mutate(s => prepareReminders(s, { buildingId: '30' }, 'staff_1'));
    assert.ok(out.queued > 0);
    const item = store.read().outbox.find(o => o.type === 'payment_reminder');
    const result = await dispatch(store, item.id);
    assert.equal(result.status, 'simulated');
    const stored = store.read().outbox.find(o => o.id === item.id);
    assert.equal(stored.status, 'simulated');
    assert.ok(stored.payload.text.includes('Saldo registrado'));
  } finally { store.close(); }
});

test('Operaciones no puede preparar recordatorios', () => {
  const store = openStore(':memory:');
  try {
    assert.throws(() => store.mutate(s => prepareReminders(s, { buildingId: '30' }, 'staff_3')), /permisos/);
    assert.throws(() => store.mutate(s => prepareReminders(s, { buildingId: '99' }, 'staff_1')), /Consorcio inválido/);
  } finally { store.close(); }
});

test('el extracto se reconoce aunque el correo traiga texto antes del encabezado', () => {
  const text = 'Banco Demo\nEstimado consorcio\n\nid;fecha;importe;pagador;identificador;alias;referencia\nMOV-1;2026-09-08;100000,01;Lucía Gómez;PAGADOR-DEMO-01;;Expensas\n';
  const csv = extractStatementCsv(text);
  assert.ok(csv.startsWith('id;fecha;importe'));
  assert.equal(csv.split('\n').filter(Boolean).length, 2);
  assert.equal(extractStatementCsv('Hola, adjuntamos la liquidación del mes.'), null);
  assert.equal(extractStatementCsv('id;fecha;importe\n'), null);
  assert.equal(extractStatementCsv(''), null);
});

test('la importación desde Gmail usa el mismo importador y no repite el mismo correo', async () => {
  const store = openStore(':memory:');
  const originalFetch = globalThis.fetch;
  const bodies = {
    'st-ok': 'Banco Demo\n\nid;fecha;importe;pagador;identificador;alias;referencia\nMOV-900;2026-09-08;100000,01;Lucía Gómez;PAGADOR-DEMO-01;;Expensas\nMOV-901;2026-09-08;5.000,00;Otro;SIN-ID;;Expensas\n',
    'st-bad': 'Adjuntamos el resumen en formato PDF. Cualquier consulta, avisen.',
  };
  globalThis.fetch = async value => {
    const url = new URL(String(value));
    let body;
    if (url.hostname === 'oauth2.googleapis.com') body = { access_token: 'test-access', expires_in: 3600 };
    else if (url.pathname.endsWith('/messages')) body = { messages: [{ id: 'st-ok' }, { id: 'st-bad' }] };
    else { const id = url.pathname.split('/').at(-1).split('?')[0]; body = { payload: { mimeType: 'text/plain', body: { data: Buffer.from(bodies[id] || '').toString('base64url') } } }; }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    await withEnv({ INTEGRATIONS_MODE: 'live', GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', GOOGLE_REFRESH_TOKEN: 'test-refresh', GMAIL_STATEMENT_BUILDING_ID: '30', GMAIL_STATEMENT_QUERY: 'label:extractos' }, async () => {
      const first = await pollStatements(store);
      assert.equal(first.imported, 2);
      assert.equal(first.errors.length, 1);
      assert.match(first.errors[0].reason, /no contiene un CSV/);
      assert.equal(store.read().payments.length, 2);
      assert.ok(store.read().payments.some(p => p.bankId === 'MOV-900' && p.confidence === 'exact' && p.unitId === null));
      assert.equal(store.read().statementImports.length, 2);
      assert.ok(store.read().audit.some(event => event.action === 'Extracto no importado'));

      const second = await pollStatements(store);
      assert.equal(second.imported, 0);
      assert.equal(second.errors.length, 0);
      assert.equal(store.read().payments.length, 2);
      assert.equal(store.read().statementImports.length, 2);
    });
  } finally { globalThis.fetch = originalFetch; store.close(); }
});

test('sin configuración la importación de extractos falla en lugar de adivinar el consorcio', async () => {
  const store = openStore(':memory:');
  try {
    await assert.rejects(() => pollStatements(store), /INTEGRATIONS_MODE=live/);
    await withEnv({ INTEGRATIONS_MODE: 'live', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'r', GMAIL_STATEMENT_BUILDING_ID: '' }, async () => {
      await assert.rejects(() => pollStatements(store), /GMAIL_STATEMENT_BUILDING_ID/);
    });
    await withEnv({ INTEGRATIONS_MODE: 'live', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'r', GMAIL_STATEMENT_BUILDING_ID: '99' }, async () => {
      await assert.rejects(() => pollStatements(store), /no corresponde a un consorcio existente/);
    });
    assert.equal(store.read().payments.length, 0);
  } finally { store.close(); }
});

test('una planilla con una fila inválida no deja pagos a medio importar', async () => {
  const store = openStore(':memory:');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async value => {
    const url = new URL(String(value));
    let body;
    if (url.hostname === 'oauth2.googleapis.com') body = { access_token: 'test-access', expires_in: 3600 };
    else if (url.pathname.endsWith('/messages')) body = { messages: [{ id: 'st-mixed' }] };
    else body = { payload: { mimeType: 'text/plain', body: { data: Buffer.from('id;fecha;importe\nMOV-950;2026-09-08;1.000,00\nMOV-951;2026-02-30;2.000,00\n').toString('base64url') } } };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const result = await withEnv({ INTEGRATIONS_MODE: 'live', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'r', GMAIL_STATEMENT_BUILDING_ID: '30' }, () => pollStatements(store));
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0].reason, /fecha válida/);
    assert.equal(store.read().payments.length, 0, 'la transacción completa se revierte');
    assert.equal(store.read().statementImports.length, 1);
  } finally { globalThis.fetch = originalFetch; store.close(); }
});

test('los recordatorios no tocan la cuenta corriente ni la bandeja de pagos', () => {
  const store = openStore(':memory:');
  try {
    const before = store.read();
    store.mutate(s => prepareReminders(s, { buildingId: '30' }, 'staff_1'));
    const after = store.read();
    assert.deepEqual(after.ledger, before.ledger);
    assert.deepEqual(after.payments, before.payments);
    assert.deepEqual(after.units.map(u => u.balance), before.units.map(u => u.balance));
  } finally { store.close(); }
});

test('emitir y cobrar mueve el saldo que usan los recordatorios', () => {
  const store = openStore(':memory:');
  try {
    store.mutate(s => { addExpense(s, { buildingId: '40', period: '2026-09', description: 'Limpieza de tanque', amount: '120000' }, 'staff_2'); issueLiquidation(s, { buildingId: '40', period: '2026-09', due1: '2027-01-20', due2: '2027-01-30' }, 'staff_2'); });
    const first = store.mutate(s => prepareReminders(s, { buildingId: '40' }, 'staff_1'));
    assert.equal(first.queued, 2);
    assert.ok(first.units.every(item => item.outstanding > 0));
  } finally { store.close(); }
});
