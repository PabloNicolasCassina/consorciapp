import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore, seed } from '../src/store.mjs';
import * as d from '../src/domain.mjs';
import { availableSlots, sendWhatsapp } from '../src/integrations.mjs';

const claim = (s, text, extra = {}) => d.createClaim(s, { unitId: '3002', channel: 'office', text, ...extra }).claim;

async function withEnv(values, run) {
  const old = Object.fromEntries(Object.keys(values).map(name => [name, process.env[name]]));
  const originalFetch = globalThis.fetch;
  Object.assign(process.env, values);
  try { await run(); } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of Object.entries(old)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
}
const json = body => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

test('una consulta por gastos no se confunde con un incidente de gas', () => {
  assert.equal(claim(seed(), 'Consulta por los gastos de septiembre').priority, 'normal');
});

test('las formas habituales de informar una fuga de gas son críticas', () => {
  for (const text of ['Hay una pérdida de gas en la cocina', 'Siento olor fuerte a gas en el pasillo', 'Huele mucho a gas en el palier', 'Hay un escape de gas en el sótano', 'Hay olor a gas']) {
    assert.equal(claim(seed(), text).priority, 'critica', text);
  }
});

test('ampliar un reclamo con un incidente sube la prioridad y nunca la baja', () => {
  const s = seed();
  const c = claim(s, 'La puerta del hall no cierra bien');
  assert.equal(c.priority, 'normal');
  claim(s, 'Ahora hay una inundación en el hall', { claimId: c.id });
  assert.equal(c.priority, 'alta');
  claim(s, 'Hay olor a gas en el hall', { claimId: c.id });
  claim(s, 'Sigue la inundación en el hall', { claimId: c.id });
  assert.equal(c.priority, 'critica');
});

test('un pago de un período cerrado no frena la imputación del resto', () => {
  const s = seed();
  d.closePeriod(s, '30:2026-08', 'staff_2', '2026-10-01');
  d.importPayments(s, { buildingId: '30', csv: 'id;fecha;importe;identificador\nOLD;2026-09-15;100,00;PAGADOR-DEMO-01\nNEW;2026-10-05;100,00;PAGADOR-DEMO-02' }, 'staff_2');
  assert.deepEqual(d.reconcileExact(s, '30', 'staff_2'), { posted: 1, skipped: 1 });
  assert.equal(s.payments.find(p => p.bankId === 'OLD').status, 'pending');
  assert.equal(s.payments.find(p => p.bankId === 'NEW').status, 'posted');
});

test('quien pagó en término no recibe un recargo de cero pesos', () => {
  const s = seed();
  d.importPayments(s, { buildingId: '30', csv: 'id;fecha;importe;identificador\nOK;2026-09-08;100000,01;PAGADOR-DEMO-01' }, 'staff_2');
  d.reconcileExact(s, '30', 'staff_2');
  d.closePeriod(s, '30:2026-08', 'staff_2', '2026-10-01');
  assert.equal(s.ledger.filter(l => l.type === 'surcharge' && l.unitId === '3001').length, 0);
  assert.equal(s.ledger.filter(l => l.type === 'surcharge' && l.unitId === '3002').length, 1);
  assert.equal(d.balance(s, '3001'), 0);
});

test('si Google tiene ocupados los primeros horarios se ofrecen y reservan los siguientes', async () => {
  const store = openStore(':memory:');
  await withEnv({ INTEGRATIONS_MODE: 'live', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'x', GOOGLE_REFRESH_TOKEN: 'x', GOOGLE_CALENDAR_ID: 'cal' }, async () => {
    const first = d.localSlots(store.read());
    assert.equal(first.length, 12);
    globalThis.fetch = async url => String(url).includes('oauth2')
      ? json({ access_token: 'test', expires_in: 0 })
      : json({ calendars: { cal: { busy: [{ start: first[0].start, end: first.at(-1).end }] } } });
    const { slots, source } = await availableSlots(store);
    assert.equal(source, 'google');
    assert.ok(slots.length > 0 && slots.length <= 12);
    assert.ok(slots.every(slot => new Date(slot.start) >= new Date(first.at(-1).end)));
    const booked = store.mutate(s => d.bookAppointment(s, { claimId: 'REC-1002', start: slots[0].start }));
    assert.equal(booked.start, slots[0].start);
  });
  store.close();
});

test('la plantilla de WhatsApp viaja sin saltos de línea; el texto libre los conserva', async () => {
  const store = openStore(':memory:');
  const sent = [];
  await withEnv({ WHATSAPP_TOKEN: 'x', WHATSAPP_PHONE_ID: 'x', WHATSAPP_APP_SECRET: 'x', WHATSAPP_VERIFY_TOKEN: 'x', WHATSAPP_NOTIFICATION_TEMPLATE: 'aviso' }, async () => {
    globalThis.fetch = async (_, options) => { sent.push(JSON.parse(options.body)); return json({ messages: [{ id: 'wa' }] }); };
    const payload = { to: '5493510000001', text: 'Hola Lucía.\nSaldo registrado:\t$ 100.\n\nGracias.' };
    await sendWhatsapp(store, payload);
    assert.equal(sent[0].template.components[0].parameters[0].text, 'Hola Lucía. Saldo registrado: $ 100. Gracias.');
    store.mutate(s => s.inbox.push({ sourceId: 'w', channel: 'whatsapp', sender: payload.to, at: new Date().toISOString() }));
    await sendWhatsapp(store, payload);
    assert.equal(sent[1].text.body, payload.text);
  });
  store.close();
});

test('un período cerrado no vuelve a evaluarse aunque cambie el saldo al vencimiento', () => {
  const s = seed();
  d.importPayments(s, { buildingId: '30', csv: 'id;fecha;importe;identificador\nOK;2026-09-08;100000,01;PAGADOR-DEMO-01' }, 'staff_2');
  d.reconcileExact(s, '30', 'staff_2');
  const closed = d.closePeriod(s, '30:2026-08', 'staff_2', '2026-10-01');
  s.ledger.push({ id: 'late', unitId: '3001', period: '2026-08', type: 'adjustment', amount: 5000000, date: '2026-09-09', description: 'Cargo retroactivo' });
  const before = s.ledger.length;
  d.assessSurcharges(s, '30', '2026-12-31');
  assert.equal(s.ledger.length, before);
  assert.equal(closed.balances['3001'], 0);
});
