import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { openStore, seed } from '../src/store.mjs';
import * as d from '../src/domain.mjs';
import { STAFF_SESSION_HOURS } from '../src/staff-auth.mjs';
import { withServer } from './support/server.mjs';

const PASSWORD = 'tres gatos verdes';
const WRONG = /^Error: Usuario o contraseña incorrectos\. Después de cinco intentos fallidos la espera va de dos minutos a una hora\.$/;
const people = seed().staff;
const [ADMIN, ACCOUNTANT, OPERATOR] = people;

function withAuth(run) {
  const store = openStore(':memory:');
  try { run(store.staffAuth, store); } finally { store.close(); }
}
const join = (auth, person, username, password = PASSWORD) => auth.redeem(people, { code: auth.invite(person).code, username, password });

test('la primera cuenta tiene que ser de administración', () => withAuth(auth => {
  assert.equal(auth.enabled(), false);
  assert.throws(() => auth.invite(ACCOUNTANT), /administración/);
  assert.throws(() => auth.invite({ ...ADMIN, active: false }), /dada de baja/);
  assert.throws(() => auth.invite(undefined), /no existe/);
  const session = join(auth, ADMIN, ' Nico.Admin ');
  assert.equal(auth.enabled(), true);
  assert.equal(auth.sessionFrom(session.token, people).staffId, ADMIN.id);
  assert.equal(auth.summary()[ADMIN.id].username, 'nico.admin');
  join(auth, ACCOUNTANT, 'conta');
}));

test('un error de tipeo no gasta el código, y usado o reemplazado no vuelve a servir', () => withAuth(auth => {
  const old = auth.invite(ADMIN).code;
  const { code } = auth.invite(ADMIN);
  const redeem = extra => auth.redeem(people, { code, username: 'admin', password: PASSWORD, ...extra });
  assert.throws(() => redeem({ code: old }), /inválido o vencido/);
  assert.throws(() => redeem({ code: '' }), /inválido o vencido/);
  assert.throws(() => redeem({ username: 'a' }), /usuario/);
  for (const password of ['corta', '1234567890', 'aaaaaaaaaaaa', 'x'.repeat(201), undefined, 1234567890123]) assert.throws(() => redeem({ password }), /contraseña/);
  assert.throws(() => redeem({ username: 'administradora', password: 'Administradora' }), /predecible/);
  redeem({ code: code.toLowerCase() });
  assert.throws(() => redeem(), /inválido o vencido/);
  assert.throws(() => join(auth, OPERATOR, 'ADMIN'), /ya está en uso/);
}));

test('códigos y sesiones vencen', t => withAuth(auth => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { code, hours } = auth.invite(ADMIN);
  t.mock.timers.tick(hours * 3600000);
  assert.throws(() => auth.redeem(people, { code, username: 'admin', password: PASSWORD }), /vencido/);
  const { token } = join(auth, ADMIN, 'admin');
  t.mock.timers.tick(STAFF_SESSION_HOURS * 3600000 - 1000);
  assert.ok(auth.sessionFrom(token, people));
  t.mock.timers.tick(1000);
  assert.equal(auth.sessionFrom(token, people), null);
}));

test('cinco fallos bloquean dos minutos sin destruir la cuenta', t => withAuth(auth => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  join(auth, ADMIN, 'admin');
  const login = (username, password) => auth.login(people, { username, password });
  assert.throws(() => login('nadie', PASSWORD), WRONG);
  for (let i = 0; i < 5; i++) assert.throws(() => login('admin', 'otra cosa'), WRONG);
  // Same answer as for an unknown user: the lock must not reveal which users exist.
  assert.throws(() => login('admin', PASSWORD), WRONG);
  t.mock.timers.tick(2 * 60000 + 1);
  assert.equal(login('ADMIN', PASSWORD).staffId, ADMIN.id);
}));

test('restablecer la contraseña cierra las sesiones anteriores; pedir el código no', () => withAuth(auth => {
  const first = join(auth, ADMIN, 'admin');
  const { code } = auth.invite(ADMIN);
  assert.ok(auth.sessionFrom(first.token, people));
  auth.redeem(people, { code, username: 'admin', password: 'otra clave larga' });
  assert.equal(auth.sessionFrom(first.token, people), null);
  assert.throws(() => auth.login(people, { username: 'admin', password: PASSWORD }), /incorrectos/);
  assert.ok(auth.login(people, { username: 'admin', password: 'otra clave larga' }));
}));

test('una persona dada de baja no entra ni conserva la sesión', () => withAuth((auth, store) => {
  join(auth, ADMIN, 'admin'); const { token } = join(auth, OPERATOR, 'laura');
  store.mutate(s => d.setStaffActive(s, OPERATOR.id, false, ADMIN.id));
  const staff = store.read().staff;
  assert.equal(auth.sessionFrom(token, staff), null);
  assert.throws(() => auth.login(staff, { username: 'laura', password: PASSWORD }), /incorrectos/);
  assert.throws(() => store.mutate(s => d.setStaffActive(s, ADMIN.id, false, ADMIN.id)), /vos mismo/);
  assert.throws(() => store.mutate(s => d.setStaffActive(s, OPERATOR.id, true, ACCOUNTANT.id)), /permisos/);
  assert.throws(() => store.mutate(s => d.setStaffActive(s, 'staff_nada', true, ADMIN.id)), /inexistente/);
}));

const cookieOf = response => response.setCookie[0].split(';')[0];
async function office({ call }) {
  const post = (path, body, cookie = '', method = 'POST') => call(path, { method, body, headers: { Cookie: cookie } });
  const enter = async (staffId, username, by) => {
    const invite = await post('/api/access/invite', { staffId, actor: 'staff_1' }, by);
    assert.equal(invite.status, 201, invite.text);
    const redeemed = await post('/api/access/redeem', { code: invite.json.code, username, password: PASSWORD });
    assert.equal(redeemed.status, 200, redeemed.text);
    return cookieOf(redeemed);
  };
  return { post, enter };
}

test('sin cuentas el panel conserva la clave compartida y el selector de rol', async () => {
  await withServer(async ({ call }) => {
    assert.deepEqual((await call('/api/state')).json.session, { mode: 'shared', staffId: null });
    assert.equal((await call('/api/state', { headers: { Authorization: '' } })).json.login, 'token');
    const login = await call('/api/login', { method: 'POST', body: { token: 'portal-test-token' }, headers: { Authorization: '' } });
    assert.equal((await call('/api/state', { headers: { Authorization: '', Cookie: cookieOf(login) } })).status, 200);
    assert.equal((await call('/api/access/invite', { method: 'POST', body: { staffId: 'staff_1', actor: 'staff_3' } })).status, 403);
    assert.equal((await call('/api/access/invite', { method: 'POST', body: { staffId: 'staff_3', actor: 'staff_1' } })).status, 400);
    await call('/api/claims', { method: 'POST', body: { actor: 'staff_3', unitId: '3002', channel: 'office', text: 'No hay luz en el palier' } });
    assert.equal((await call('/api/state')).json.audit.find(x => x.action === 'Reclamo registrado').actor, 'staff_3');
  });
});

test('con cuentas, la sesión define quién actúa y la clave compartida deja de servir', async () => {
  await withServer(async server => {
    const { call } = server; const { post, enter } = await office(server);
    const shared = cookieOf(await call('/api/login', { method: 'POST', body: { token: 'portal-test-token' } }));
    const admin = await enter('staff_1', 'admin');
    // `call` always sends the shared key as a bearer token.
    for (const cookie of ['', shared, 'consorcio_session=inventada']) {
      const denied = await call('/api/state', { headers: { Cookie: cookie } });
      assert.equal(denied.status, 401); assert.equal(denied.json.login, 'accounts');
      assert.equal((await call('/api/backup', { headers: { Cookie: cookie } })).status, 401);
      assert.equal((await post('/api/claims', { actor: 'staff_1', unitId: '3002', channel: 'office', text: 'No hay luz en el palier' }, cookie)).status, 401);
    }
    assert.equal((await post('/api/login', { token: 'portal-test-token' })).status, 401);
    const operator = await enter('staff_3', 'laura', admin);

    assert.equal((await post('/api/expenses', { actor: 'staff_1', buildingId: '30', period: '2026-09', category: 'otros', description: 'Gasto ajeno', amount: '1,00' }, operator)).status, 403);
    assert.equal((await post('/api/access/invite', { actor: 'staff_1', staffId: 'staff_1' }, operator)).status, 403);
    assert.equal((await post('/api/claims', { actor: 'staff_1', unitId: '3002', channel: 'office', text: 'No hay luz en el palier' }, operator)).status, 201);
    const state = (await call('/api/state', { headers: { Cookie: admin } })).json;
    assert.equal(state.audit.find(x => x.action === 'Reclamo registrado').actor, 'staff_3');
    assert.deepEqual(state.session, { mode: 'accounts', staffId: 'staff_1' });
    assert.equal(state.staffAccess.staff_3.username, 'laura');
    const limited = (await call('/api/state', { headers: { Cookie: operator } })).json;
    assert.deepEqual(limited.session, { mode: 'accounts', staffId: 'staff_3' }); assert.deepEqual(limited.staffAccess, {});
    assert.ok(!/laura|staffAccess|password/.test((await call('/api/backup', { headers: { Cookie: admin } })).text.replace(/Laura/g, '')), 'el respaldo no lleva cuentas');
    assert.equal((await call('/api/portal')).json.error, 'Ingresá con el código de tu unidad');
  });
});

test('el simulador del asistente no presta los permisos de otra persona', async () => {
  await withServer(async server => {
    const { call } = server; const { post, enter } = await office(server);
    const admin = await enter('staff_1', 'admin'); const operator = await enter('staff_3', 'laura', admin);
    const approve = sender => post('/api/assistant', { sender, text: 'AUTORIZAR approval_demo', channel: 'whatsapp' }, operator);
    assert.equal((await approve(ADMIN.phone)).status, 403);
    assert.equal((await approve(OPERATOR.phone)).status, 403);
    const read = async () => (await call('/api/state', { headers: { Cookie: admin } })).json;
    assert.equal((await read()).approvals.find(x => x.id === 'approval_demo').status, 'pending');
    assert.equal((await post('/api/assistant', { sender: people[2].phone, text: '¿Qué reclamos hay pendientes?', forceDemo: true }, operator)).status, 200);
    assert.equal((await post('/api/assistant', { sender: seed().units[0].phone, text: '¿Cuánto debo?', forceDemo: true }, operator)).status, 200);
    assert.equal((await read()).audit.find(x => x.action === 'Conversación de cliente simulada').actor, 'staff_3');
  });
});

test('cerrar sesión y dar de baja cortan el acceso al instante', async () => {
  await withServer(async server => {
    const { call } = server; const { post, enter } = await office(server);
    const admin = await enter('staff_1', 'admin'); const operator = await enter('staff_3', 'laura', admin);
    const status = async cookie => (await call('/api/state', { headers: { Cookie: cookie } })).status;
    assert.equal((await post('/api/staff/staff_1', { active: false }, operator, 'PATCH')).status, 403);
    assert.equal((await post('/api/staff/staff_3', { active: 'no' }, admin, 'PATCH')).status, 400);
    assert.equal((await post('/api/staff/staff_3', { active: false }, admin, 'PATCH')).json.active, false);
    assert.equal(await status(operator), 401);
    assert.equal((await post('/api/staff/staff_3', { active: true }, admin, 'PATCH')).json.active, true);
    assert.equal(await status(operator), 401, 'reactivar no devuelve la sesión');
    assert.equal((await post('/api/login', { username: 'laura', password: PASSWORD })).status, 401, 'reactivar pide un código nuevo');
    const second = await post('/api/login', { username: 'admin', password: PASSWORD });
    assert.match(second.setCookie[0], /HttpOnly; SameSite=Strict/);
    assert.equal((await post('/api/logout', {}, cookieOf(second))).status, 200);
    assert.equal(await status(cookieOf(second)), 401); assert.equal(await status(admin), 200);
  });
});

test('dar de baja anula los códigos pendientes, también los que generó esa persona', async () => {
  await withServer(async server => {
    const { call } = server; const { post, enter } = await office(server);
    const admin = await enter('staff_1', 'admin');
    const other = (await post('/api/staff', { name: 'Otra administradora', phone: '5493517777777', role: 'admin' }, admin)).json;
    const second = await enter(other.id, 'otra', admin);
    const kept = (await post('/api/access/invite', { staffId: 'staff_1' }, second)).json.code;
    await post(`/api/staff/${other.id}`, { active: false }, admin, 'PATCH');
    assert.equal((await post('/api/access/redeem', { code: kept, username: 'admin', password: 'me quedo con esto' })).status, 400);
    assert.equal((await call('/api/state', { headers: { Cookie: admin } })).status, 200);
    assert.equal((await post('/api/login', { username: 'admin', password: PASSWORD })).status, 200);
  });
});

test('reactivar a alguien inactivo en un respaldo restaurado no revive su cuenta', async () => {
  await withServer(async server => {
    const { call, dbPath } = server; const { post, enter } = await office(server);
    const admin = await enter('staff_1', 'admin'); const operator = await enter('staff_3', 'laura', admin);
    const store = openStore(dbPath);
    try { store.mutate(s => { s.staff.find(x => x.id === 'staff_3').active = false; }); } finally { store.close(); }
    const read = cookie => call('/api/state', { headers: { Cookie: cookie } });
    assert.equal((await read(operator)).status, 401);
    await post('/api/staff/staff_3', { active: true }, admin, 'PATCH');
    assert.equal((await read(operator)).status, 401);
    assert.equal((await post('/api/login', { username: 'laura', password: PASSWORD })).status, 401);
    const again = await enter('staff_3', 'laura', admin);
    await post('/api/staff/staff_3', { active: true }, admin, 'PATCH');
    assert.equal((await read(again)).status, 200, 'confirmar a alguien activo no le quita la cuenta');
  });
});

test('una cookie o un cuerpo mal formados no rompen el ingreso', async () => {
  await withServer(async server => {
    const { call } = server; const { post, enter } = await office(server);
    const broken = { Cookie: 'consorcio_session=%; consorcio_vecino=%' };
    assert.equal((await call('/api/state', { headers: broken })).status, 200, 'la clave compartida sigue valiendo');
    for (const path of ['/', '/portal']) assert.equal((await call(path, { headers: broken })).status, 200);
    assert.equal((await call('/api/portal', { headers: broken })).status, 401);
    const shared = await post('/api/login', { token: 'portal-test-token' }); assert.match(shared.setCookie[0], /Max-Age=28800/);
    await enter('staff_1', 'admin');
    assert.equal((await call('/api/state', { headers: broken })).status, 401);
    assert.match((await post('/api/login', null)).json.error, /^Usuario o contraseña/);
    assert.match((await post('/api/access/redeem', null)).json.error, /^Código inválido/);
  });
});

test('el comando de la computadora devuelve el acceso y la base no guarda secretos legibles', async () => {
  await withServer(async server => {
    const { post, enter } = await office(server); const { dbPath } = server;
    await enter('staff_1', 'admin');
    const run = (...args) => execFileSync(process.execPath, ['scripts/access.mjs', ...args, '--db', dbPath], { encoding: 'utf8' });
    assert.match(run(), /staff_1 .* usuario admin[\s\S]*staff_2 .* sin cuenta/);
    const code = /: ([A-Z2-9]{10})\n/.exec(run('staff_1'))[1];
    assert.equal((await post('/api/access/redeem', { code, username: 'admin', password: 'clave recuperada' })).status, 200);
    assert.equal((await post('/api/login', { username: 'admin', password: PASSWORD })).status, 401);
    const missing = spawnSync(process.execPath, ['scripts/access.mjs', '--db', `${dbPath}.nada`], { encoding: 'utf8' });
    assert.equal(missing.status, 1); assert.match(missing.stderr, /No existe la base/);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const stored = JSON.stringify(['staff_credentials', 'staff_sessions', 'staff_invites'].map(name => db.prepare(`SELECT * FROM ${name}`).all())); db.close();
    assert.ok(!stored.includes('clave recuperada') && !stored.includes(code));
  });
});
