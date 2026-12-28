import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ADMIN = 'portal-test-token';

async function freePort() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

async function withServer(run) {
  const folder = mkdtempSync(join(tmpdir(), 'consorcio-portal-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['src/server.mjs'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), DATABASE_PATH: join(folder, 'portal.db'), APP_ADMIN_TOKEN: ADMIN, AI_PROVIDER: 'demo', INTEGRATIONS_MODE: 'demo', TRELLO_MODE: 'demo', AUTO_DISPATCH: 'false', GEMINI_API_KEY: '', OPENROUTER_API_KEY: '', TRELLO_KEY: '', TRELLO_TOKEN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = ''; child.stderr.on('data', data => stderr += data);
  try {
    await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error(stderr || 'el servidor no inició'); })]);
    const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
      const res = await fetch(base + path, { method, headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
      return { status: res.status, json, text, setCookie: res.headers.getSetCookie ? res.headers.getSetCookie() : [] };
    };
    await run({ call, base, dbPath: join(folder, 'portal.db') });
  } finally {
    child.kill('SIGTERM');
    await once(child, 'exit').catch(() => {});
    rmSync(folder, { recursive: true, force: true });
  }
}

const cookieOf = setCookies => setCookies.map(value => value.split(';')[0]).find(value => value.startsWith('consorcio_vecino='));

const PIN = '482915';
async function loginAs(call, unitId) {
  const issued = await call('/api/access-codes', { method: 'POST', body: { actor: 'staff_1', unitId } });
  assert.equal(issued.status, 201);
  const login = await call('/api/portal/login', { method: 'POST', headers: { Authorization: '' }, body: { unitId, pin: PIN, code: issued.json.code } });
  assert.equal(login.status, 200, login.text);
  return { issued: issued.json, login, cookie: cookieOf(login.setCookie), pin: PIN };
}

// S1/S2: one-time code, hardened cookie, and the raw token never reaches the API.
test('S1/S2: el login entrega cookie HttpOnly SameSite=Strict y el código no se reutiliza', async () => {
  await withServer(async ({ call, base }) => {
    const { issued, login, cookie } = await loginAs(call, '3001');
    const raw = login.setCookie.find(value => value.startsWith('consorcio_vecino='));
    assert.match(raw, /HttpOnly/);
    assert.match(raw, /SameSite=Strict/);
    assert.match(raw, /Path=\//);
    assert.match(raw, /Max-Age=2592000/);
    assert.ok(cookie);
    const reused = await call('/api/portal/login', { method: 'POST', headers: { Authorization: '' }, body: { unitId: '3001', pin: PIN, code: issued.code } });
    assert.equal(reused.status, 401);
    assert.equal(reused.json.error, 'Ese código ya fue usado. Pedí uno nuevo a la administración.');
    const anonymous = await call('/api/portal', { headers: { Authorization: '' } });
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.json.error, 'Ingresá con el código de tu unidad');
    assert.equal((await fetch(base + '/api/portal', { headers: { Cookie: cookie } })).status, 200);
  });
});

// S1/S2: after the first access the resident enters with the PIN only.
test('S1/S2: el PIN solo alcanza para volver a entrar y uno incorrecto no abre sesión', async () => {
  await withServer(async ({ call }) => {
    const { cookie, pin } = await loginAs(call, '3001');
    assert.ok(cookie);
    const wrong = await call('/api/portal/login', { method: 'POST', headers: { Authorization: '' }, body: { unitId: '3001', pin: '999999' } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.json.error, 'PIN incorrecto');
    const again = await call('/api/portal/login', { method: 'POST', headers: { Authorization: '' }, body: { unitId: '3001', pin } });
    assert.equal(again.status, 200, again.text);
    assert.ok(cookieOf(again.setCookie));
    const noPin = await call('/api/portal/login', { method: 'POST', headers: { Authorization: '' }, body: { unitId: '3002', pin } });
    assert.equal(noPin.status, 401);
    assert.match(noPin.json.error, /todavía no tiene PIN/);
  });
});

// S1: a code typed with an invalid PIN must not burn the code.
test('S1: un PIN inválido no consume el código de alta', async () => {
  await withServer(async ({ call }) => {
    const issued = await call('/api/access-codes', { method: 'POST', body: { actor: 'staff_1', unitId: '3001' } });
    const bad = await call('/api/portal/login', { method: 'POST', headers: { Authorization: '' }, body: { unitId: '3001', pin: '123456', code: issued.json.code } });
    assert.equal(bad.status, 401);
    assert.match(bad.json.error, /predecible/);
    const good = await call('/api/portal/login', { method: 'POST', headers: { Authorization: '' }, body: { unitId: '3001', pin: '314159', code: issued.json.code } });
    assert.equal(good.status, 200, good.text);
  });
});

// S4: the office can revoke every device and the PIN keeps working.
test('S4: revocar sesiones cierra los dispositivos abiertos y conserva el PIN', async () => {
  await withServer(async ({ call }) => {
    const { cookie, pin } = await loginAs(call, '3001');
    const stateBefore = await call('/api/state', { headers: { Authorization: `Bearer ${ADMIN}` } });
    assert.equal(stateBefore.json.portalAccess['3001'].hasPin, true);
    const revoke = await call('/api/portal/revoke', { method: 'POST', body: { actor: 'staff_1', unitId: '3001' } });
    assert.equal(revoke.status, 200);
    assert.equal(revoke.json.revoked, 1);
    const closed = await call('/api/portal', { headers: { Cookie: cookie, Authorization: '' } });
    assert.equal(closed.status, 401);
    const relogin = await call('/api/portal/login', { method: 'POST', headers: { Authorization: '' }, body: { unitId: '3001', pin } });
    assert.equal(relogin.status, 200);
  });
});

// S2/S5: the resident cookie opens nothing in the office.
test('S2/S5: la cookie del vecino no abre estado, respaldo ni acciones de oficina', async () => {
  await withServer(async ({ call }) => {
    const { cookie } = await loginAs(call, '3001');
    const resident = { Cookie: cookie };
    for (const [path, method, body] of [
      ['/api/state', 'GET'], ['/api/backup', 'GET'], ['/api/slots', 'GET'],
      ['/api/claims', 'POST', { unitId: '3001', channel: 'office', text: 'Reclamo escrito con cookie de vecino' }],
      ['/api/access-codes', 'POST', { unitId: '3001' }],
      ['/api/payments/import', 'POST', { buildingId: '30', csv: 'id;fecha;importe\n1;2026-09-01;10' }],
      ['/api/liquidations/preview', 'POST', { buildingId: '30', period: '2026-09', due1: '2026-10-20', due2: '2026-10-30' }],
    ]) {
      const res = await call(path, { method, body, headers: { ...resident, Authorization: '' } });
      assert.equal(res.status, 401, `${method} ${path} debe quedar en 401`);
    }
    const logout = await call('/api/portal/logout', { method: 'POST', body: {}, headers: { ...resident, Authorization: '' } });
    assert.equal(logout.status, 200);
    const after = await call('/api/portal', { headers: { ...resident, Authorization: '' } });
    assert.equal(after.status, 401, 'la sesión cerrada no vuelve a entrar');
  });
});

// S3/S5: the portal answers only for the session unit, whatever the body says.
test('S3/S5: /api/portal y las altas usan la unidad de la sesión e ignoran unitId del cuerpo', async () => {
  await withServer(async ({ call, base }) => {
    const { cookie } = await loginAs(call, '3001');
    const resident = { Cookie: cookie };
    const portal = await call('/api/portal', { headers: { ...resident, Authorization: '' } });
    assert.equal(portal.json.unit.id, '3001');
    assert.deepEqual(Object.keys(portal.json).sort(), ['balance', 'claims', 'entries', 'invoices', 'notices', 'unit']);
    assert.ok(portal.json.invoices.every(invoice => invoice.id.endsWith('3001')));
    assert.ok(portal.json.claims.every(claim => claim.id !== 'REC-1002'));
    const claim = await call('/api/portal/claims', { method: 'POST', headers: { ...resident, Authorization: '' }, body: { unitId: '3002', text: 'Pérdida de agua bajo la pileta de la cocina' } });
    assert.equal(claim.status, 201, claim.text);
    const notice = await call('/api/portal/notices', { method: 'POST', headers: { ...resident, Authorization: '' }, body: { unitId: '3002', amount: '1.000,00', date: '2026-10-01', reference: 'OP-PORTAL' } });
    assert.equal(notice.status, 201, notice.text);
    const state = (await call('/api/state')).json;
    assert.equal(state.claims.find(item => item.id === claim.json.id).unitId, '3001');
    assert.equal(state.paymentNotices.find(item => item.id === notice.json.id).unitId, '3001');
    const invoice = portal.json.invoices[0];
    assert.equal((await fetch(base + invoice.pdfHref)).status, 200);
  });
});

// S4: a notice is intent only, idempotent, and rejected values leave state untouched.
test('S4: el aviso no acredita, no duplica y los valores inválidos no mutan el estado', async () => {
  await withServer(async ({ call }) => {
    const { cookie } = await loginAs(call, '3001');
    const resident = { Cookie: cookie, Authorization: '' };
    const before = (await call('/api/state')).json;
    const first = await call('/api/portal/notices', { method: 'POST', headers: resident, body: { amount: '1.000,00', date: '2026-10-01', reference: 'OP-1' } });
    const second = await call('/api/portal/notices', { method: 'POST', headers: resident, body: { amount: '1.000,00', date: '2026-10-01', reference: 'OP-1' } });
    assert.equal(first.status, 201);
    assert.equal(second.json.id, first.json.id);
    const after = (await call('/api/state')).json;
    assert.equal(after.paymentNotices.filter(item => item.unitId === '3001').length, 1);
    assert.deepEqual(after.payments, before.payments);
    assert.deepEqual(after.ledger, before.ledger);
    assert.equal(after.units.find(unit => unit.id === '3001').balance, before.units.find(unit => unit.id === '3001').balance);
    const snapshot = JSON.stringify(after);
    for (const [body, message] of [
      [{ amount: '0' }, 'Indicá el importe que transferiste'],
      [{ amount: '-1' }, 'Indicá el importe que transferiste'],
      [{ amount: 'abc' }, 'El importe admite hasta dos decimales'],
      [{ amount: '100', date: '2099-01-01' }, 'El aviso no puede tener una fecha futura'],
      [{ amount: '100', date: '2026-02-30' }, 'La fecha del aviso no es válida'],
    ]) {
      const res = await call('/api/portal/notices', { method: 'POST', headers: resident, body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.json.error, message, JSON.stringify(body));
    }
    assert.equal(JSON.stringify((await call('/api/state')).json), snapshot);
  });
});

// S7: auth tables never appear in the state or the backup.
test('S7: /api/state y /api/backup no incluyen tablas ni hashes de autenticación', async () => {
  await withServer(async ({ call }) => {
    await loginAs(call, '3001');
    const state = (await call('/api/state')).text;
    const backup = (await call('/api/backup')).text;
    for (const text of [state, backup]) {
      assert.ok(!/auth_codes|auth_sessions|token_hash|code_hash/.test(text));
      assert.ok(!/[a-f0-9]{64}/.test(text), 'ningún hash de 64 hex debe viajar en el estado');
    }
    assert.ok(Array.isArray(JSON.parse(backup).data.paymentNotices));
  });
});

test('al renovar la sesión el navegador también recibe la cookie renovada', async () => {
  await withServer(async ({ call, dbPath }) => {
    const { cookie } = await loginAs(call, '3001');
    const read = () => call('/api/portal', { headers: { Authorization: '', Cookie: cookie } });
    assert.equal((await read()).setCookie.length, 0, 'una sesión reciente no reescribe la cookie');
    const db = new DatabaseSync(dbPath);
    db.prepare('UPDATE auth_sessions SET expires_at=?').run(new Date(Date.now() + 48 * 3600000).toISOString());
    db.close();
    const renewed = await read();
    assert.equal(renewed.status, 200);
    assert.equal(cookieOf(renewed.setCookie), cookie);
    assert.match(renewed.setCookie[0], /HttpOnly; SameSite=Strict; Path=\/; Max-Age=2592000/);
  });
});

test('detrás de un proxy HTTPS la cookie del vecino es Secure', async () => {
  await withServer(async ({ call }) => {
    const issued = await call('/api/access-codes', { method: 'POST', body: { actor: 'staff_1', unitId: '3001' } });
    const login = await call('/api/portal/login', { method: 'POST', headers: { Authorization: '', 'X-Forwarded-Proto': 'https' }, body: { unitId: '3001', pin: PIN, code: issued.json.code } });
    assert.match(login.setCookie[0], /; Secure/);
    const local = await loginAs(call, '3002');
    assert.doesNotMatch(local.login.setCookie[0], /Secure/);
  });
});
