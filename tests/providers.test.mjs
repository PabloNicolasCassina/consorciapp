import test from 'node:test';
import assert from 'node:assert/strict';
import { seed, openStore } from '../src/store.mjs';
import * as d from '../src/domain.mjs';
import { suggestSpecialty } from '../src/providers.mjs';
import { dispatch } from '../src/integrations.mjs';
import { withServer } from './support/server.mjs';

const ELECTRICIAN = { name: ' Marta Luna ', specialty: 'Electricidad', phone: '+54 9 351 555-5555', consent: true };
const claimWith = (s, text) => d.createClaim(s, { unitId: '3002', channel: 'whatsapp', text }).claim;

test('alta de proveedor normaliza los datos y exige administración', () => {
  const s = seed();
  const p = d.addProvider(s, ELECTRICIAN, 'staff_1');
  assert.deepEqual({ ...p, id: '' }, { id: '', name: 'Marta Luna', specialty: 'Electricidad', phone: '5493515555555', consent: true, active: true });
  assert.throws(() => d.addProvider(s, { ...ELECTRICIAN, phone: '5493516666666' }, 'staff_3'), /permisos/);
  assert.throws(() => d.addProvider(s, { ...ELECTRICIAN, phone: '123' }, 'staff_1'), /número/i);
  assert.throws(() => d.addProvider(s, { ...ELECTRICIAN, name: ' ' }, 'staff_1'), /nombre/i);
  assert.throws(() => d.addProvider(s, { ...ELECTRICIAN, specialty: 'Magia' }, 'staff_1'), /especialidad/i);
  assert.equal(s.providers.length, 2);
});

test('una persona puede tener dos especialidades, pero no repetir la misma', () => {
  const s = seed();
  d.addProvider(s, ELECTRICIAN, 'staff_1');
  assert.throws(() => d.addProvider(s, ELECTRICIAN, 'staff_1'), /ya está registrado/);
  assert.equal(d.addProvider(s, { ...ELECTRICIAN, specialty: 'Gas' }, 'staff_1').specialty, 'Gas');
});

test('editar cambia solo lo pedido en el proveedor elegido', () => {
  const s = seed();
  const p = d.addProvider(s, ELECTRICIAN, 'staff_1');
  const plumber = structuredClone(s.providers[0]);
  d.updateProvider(s, p.id, { phone: '5493517777777' }, 'staff_1');
  assert.equal(p.phone, '5493517777777'); assert.equal(p.name, 'Marta Luna'); assert.equal(p.consent, true);
  assert.deepEqual(s.providers[0], plumber);
  assert.throws(() => d.updateProvider(s, p.id, { phone: '1' }, 'staff_1'), /número/i);
  assert.equal(p.phone, '5493517777777');
  assert.throws(() => d.updateProvider(s, p.id, { active: false }, 'staff_2'), /permisos/);
  assert.throws(() => d.updateProvider(s, 'provider_nada', {}, 'staff_1'), /inexistente/);
});

test('el texto del reclamo sugiere la especialidad', () => {
  for (const [text, expected] of [
    ['Hay olor a gas en la cocina', 'Gas'], ['Pérdida de gas en el pasillo', 'Gas'],
    ['El ascensor quedó detenido', 'Ascensores'], ['No abre la puerta del ascensor', 'Ascensores'],
    ['Saltó la térmica del tablero', 'Electricidad'], ['No hay luz en el palier', 'Electricidad'],
    ['Se rompió la cerradura de entrada', 'Cerrajería'], ['La llave de paso pierde', 'Plomería'],
    ['Pérdida de agua bajo la pileta', 'Plomería'], ['Consulta sobre los gastos de este mes', null],
  ]) assert.equal(suggestSpecialty(text), expected, text);
});

test('la sugerencia elige un proveedor activo y avisa cuando falta uno', () => {
  const s = seed();
  const claim = claimWith(s, 'No hay luz en el palier desde anoche');
  assert.deepEqual(d.suggestProvider(s, claim), { specialty: 'Electricidad', providerId: null });
  assert.equal(claim.status, 'nuevo', 'una sugerencia no crea solicitudes');
  const first = d.addProvider(s, { ...ELECTRICIAN, consent: false }, 'staff_1');
  const consented = d.addProvider(s, { ...ELECTRICIAN, name: 'Otra', phone: '5493518888888' }, 'staff_1');
  assert.equal(d.suggestProvider(s, claim).providerId, consented.id, 'prefiere a quien aceptó mensajes');
  d.updateProvider(s, consented.id, { active: false }, 'staff_1');
  assert.equal(d.suggestProvider(s, claim).providerId, first.id);
});

test('un plomero dado de baja no recibe derivaciones y otro activo lo reemplaza', () => {
  const s = seed();
  d.updateProvider(s, 'provider_1', { active: false }, 'staff_1');
  assert.equal(claimWith(s, 'Hay una inundación en el baño').status, 'nuevo');
  assert.throws(() => d.requestApproval(s, 'REC-1002', 'provider_1', 'staff_1'), /dado de baja/);
  const other = d.addProvider(s, { ...ELECTRICIAN, specialty: 'Plomería' }, 'staff_1');
  const claim = claimWith(s, 'Hay una inundación en la cocina');
  assert.equal(s.approvals.find(a => a.claimId === claim.id).providerId, other.id);
});

test('no se autoriza el contacto con un proveedor dado de baja, pero sí se rechaza', () => {
  const s = seed();
  d.updateProvider(s, 'provider_1', { active: false }, 'staff_1');
  assert.throws(() => d.decideApproval(s, 'approval_demo', 'approve', 'staff_1'), /dado de baja/);
  assert.equal(s.approvals[0].status, 'pending');
  assert.equal(s.outbox.filter(o => o.type === 'provider_contact').length, 0);
  assert.equal(d.decideApproval(s, 'approval_demo', 'reject', 'staff_1').status, 'rejected');
});

test('un contacto en cola usa el número vigente y se frena si el proveedor fue dado de baja', async () => {
  const env = { INTEGRATIONS_MODE: 'live', WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_ID: '1', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'v', WHATSAPP_NOTIFICATION_TEMPLATE: 'aviso' };
  const old = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  const originalFetch = globalThis.fetch; const sent = [];
  globalThis.fetch = async (url, options) => { sent.push(JSON.parse(options.body).to); return new Response(JSON.stringify({ messages: [{ id: 'wamid' }] }), { headers: { 'Content-Type': 'application/json' } }); };
  const store = openStore(':memory:');
  try {
    store.mutate(s => { d.updateProvider(s, 'provider_1', { consent: true }, 'staff_1'); d.decideApproval(s, 'approval_demo', 'approve', 'staff_1'); });
    store.mutate(s => d.updateProvider(s, 'provider_1', { phone: '5493519999999', active: false }, 'staff_1'));
    const contact = () => store.read().outbox.find(o => o.type === 'provider_contact');
    await assert.rejects(dispatch(store, contact().id), /dado de baja/);
    assert.equal(contact().status, 'blocked'); assert.deepEqual(sent, []);
    store.mutate(s => { d.updateProvider(s, 'provider_1', { active: true }, 'staff_1'); s.outbox.find(o => o.type === 'provider_contact').status = 'queued'; });
    await dispatch(store, contact().id);
    assert.deepEqual(sent, ['5493519999999']);
  } finally {
    store.close(); globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('proveedores por HTTP: alta, edición, permisos y sugerencia calculada', async () => {
  await withServer(async ({ call }) => {
    const send = (path, body, method = 'POST') => call(path, { method, body: { actor: 'staff_1', ...body } });
    const created = await send('/api/providers', ELECTRICIAN);
    assert.equal(created.status, 201, created.text);
    const path = `/api/providers/${created.json.id}`;
    assert.equal((await send(path, { actor: 'staff_3', active: false }, 'PATCH')).status, 403);
    assert.equal((await send('/api/providers/provider_nada', {}, 'PATCH')).status, 404);
    await send('/api/claims', { unitId: '3002', channel: 'office', text: 'No hay luz en el palier' });
    let state = (await call('/api/state')).json;
    assert.ok(state.specialties.includes('Ascensores'));
    assert.deepEqual(state.claims[0].suggested, { specialty: 'Electricidad', providerId: created.json.id });
    assert.equal((await send(path, { active: false }, 'PATCH')).json.active, false);
    state = (await call('/api/state')).json;
    assert.equal(state.claims[0].suggested.providerId, null);
    assert.ok(!(await call('/api/backup')).text.includes('"suggested"'), 'la sugerencia se calcula, no se guarda');
  });
});

test('la configuración rechaza los datos de proveedor de la ruta anterior sin guardar nada', async () => {
  await withServer(async ({ call }) => {
    const send = body => call('/api/settings', { method: 'POST', body: { actor: 'staff_1', ...body } });
    const before = (await call('/api/state')).json;
    for (const old of [{ providerPhone: '5493519999999' }, { providerConsent: false }]) {
      const rejected = await send({ ...old, employeeGroupName: 'No debe guardarse' });
      assert.equal(rejected.status, 400, rejected.text);
      assert.match(rejected.json.error, /\/api\/providers/);
      assert.equal((await send({ ...old, actor: 'staff_3' })).status, 403);
    }
    const after = (await call('/api/state')).json;
    assert.deepEqual(after.settings, before.settings);
    assert.deepEqual(after.providers, before.providers);
    assert.equal(after.audit.length, before.audit.length);
    assert.equal((await send({ employeeGroupName: 'Guardia' })).status, 200);
    assert.equal((await call('/api/state')).json.settings.employeeGroupName, 'Guardia');
  });
});
