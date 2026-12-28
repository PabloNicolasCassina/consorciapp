import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createAttempts, MAX_FAILURES, originOf, WINDOW_MINUTES } from '../src/attempts.mjs';
import { lockMinutes } from '../src/auth.mjs';
import { backupFolder, checkBackup, createBackup, createSchedule, KEEP, listBackups, restoreBackup } from '../src/backup.mjs';
import { openStore, seed } from '../src/store.mjs';
import { withServer } from './support/server.mjs';

const PASSWORD = 'tres gatos verdes';
const DAY = 24 * 3600000;
const from = value => originOf({ headers: value === undefined ? {} : { 'x-forwarded-for': value } });

function withFolder(run) {
  const folder = mkdtempSync(join(tmpdir(), 'consorcio-respaldo-'));
  try { return run(join(folder, 'oficina.sqlite'), folder); } finally { rmSync(folder, { recursive: true, force: true }); }
}
function withDatabase(run) {
  return withFolder((path, folder) => { const store = openStore(path); try { return run(store, path, folder); } finally { store.close(); } });
}

test('el origen es el que informa el proxy propio, no el que declara la visita', () => {
  assert.equal(from(undefined), 'local');
  assert.equal(from('203.0.113.9'), '203.0.113.9');
  assert.equal(from('1.1.1.1, 203.0.113.9'), '203.0.113.9');
  assert.equal(from('::ffff:203.0.113.9'), '203.0.113.9');
  assert.equal(from('2001:db8:1:2:aaaa::1'), from('2001:DB8:1:2:bbbb:cccc:dddd:eeee'), 'un /64 es un solo origen');
  assert.equal(from('2001:db8::1'), '2001:db8:0:0');
  assert.notEqual(from('2001:db8:1:2::1'), from('2001:db8:1:3::1'));
});

test('veinte fallos frenan ese origen quince minutos y no a los demás', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const attempts = createAttempts();
  for (let i = 0; i < MAX_FAILURES; i++) { attempts.check('a'); attempts.fail('a'); }
  assert.throws(() => attempts.check('a'), { status: 429 });
  attempts.check('b');
  t.mock.timers.tick(WINDOW_MINUTES * 60000);
  attempts.check('a');
});

test('cada bloqueo dura el doble, hasta una hora, y entrar bien lo reinicia', t => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 50].map(lockMinutes), [2, 4, 8, 16, 32, 60, 60]);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const store = openStore(':memory:');
  try {
    const staff = store.read().staff;
    store.staffAuth.redeem(staff, { code: store.staffAuth.invite(staff[0]).code, username: 'admin', password: PASSWORD });
    store.auth.setPin('3001', '482915');
    for (const [good, bad] of [
      [() => store.staffAuth.login(staff, { username: 'admin', password: PASSWORD }), () => store.staffAuth.login(staff, { username: 'admin', password: 'otra' })],
      [() => store.auth.verifyPin('3001', '482915'), () => store.auth.verifyPin('3001', '999999')],
    ]) {
      const lock = () => { for (let i = 0; i < 5; i++) assert.throws(bad); };
      lock(); t.mock.timers.tick(2 * 60000 + 1);
      lock(); t.mock.timers.tick(2 * 60000 + 1);
      assert.throws(good, undefined, 'el segundo bloqueo dura más que el primero');
      t.mock.timers.tick(2 * 60000); good();
      lock(); t.mock.timers.tick(2 * 60000 + 1); good();
    }
  } finally { store.close(); }
});

test('una base anterior gana la columna nueva sin perder cuentas', () => withFolder(path => {
  let store = openStore(path); const staff = store.read().staff;
  store.staffAuth.redeem(staff, { code: store.staffAuth.invite(staff[0]).code, username: 'admin', password: PASSWORD }); store.auth.setPin('3001', '482915'); store.close();
  const db = new DatabaseSync(path); for (const table of ['staff_credentials', 'auth_credentials']) db.exec(`ALTER TABLE ${table} DROP COLUMN lock_count`); db.close();
  store = openStore(path);
  try { assert.ok(store.staffAuth.login(staff, { username: 'admin', password: PASSWORD })); assert.ok(store.auth.verifyPin('3001', '482915')); } finally { store.close(); }
}));

test('hay un respaldo por día, completo y privado, y se conservan los últimos', () => withDatabase((store, path) => {
  const schedule = createSchedule(store, path); const start = Date.now() - 40 * DAY;
  assert.deepEqual(schedule.status(), { lastAt: null, error: null });
  const first = schedule.run(new Date(start));
  assert.equal(schedule.run(new Date(start + DAY - 1)), null);
  assert.equal(statSync(first).mode & 0o777, 0o600); assert.equal(checkBackup(first).units, seed().units.length);
  writeFileSync(join(backupFolder(path), 'pre-restore-mio.sqlite'), 'ajeno');
  for (let i = 1; i <= KEEP + 2; i++) assert.ok(schedule.run(new Date(start + i * DAY)));
  assert.equal(listBackups(path).length, KEEP); assert.ok(!existsSync(first)); assert.ok(existsSync(join(backupFolder(path), 'pre-restore-mio.sqlite')));
  assert.equal(schedule.status().lastAt, new Date(start + (KEEP + 2) * DAY).toISOString());
}));

test('si el respaldo falla se informa, no queda uno a medias y no se borran los buenos', t => withDatabase((store, path) => {
  t.mock.method(console, 'error', () => {});
  createBackup(store, path, { now: new Date(Date.now() - 3 * DAY) });
  const schedule = createSchedule({ copyTo() { throw new Error('disco lleno'); } }, path);
  assert.equal(schedule.run(), null);
  assert.equal(schedule.status().error, 'disco lleno');
  assert.equal(readdirSync(backupFolder(path)).length, 1); assert.equal(listBackups(path).length, 1);
}));

test('una carpeta de respaldos inaccesible se informa y no tira la app', t => withDatabase((store, path) => {
  t.mock.method(console, 'error', () => {});
  writeFileSync(backupFolder(path), 'no es una carpeta');
  const schedule = createSchedule(store, path);
  assert.equal(schedule.run(), null);
  assert.equal(schedule.status().lastAt, null); assert.match(schedule.status().error, /ENOTDIR|EEXIST/);
}));

test('los respaldos manuales no desplazan a los diarios', () => withDatabase((store, path) => {
  for (let i = 1; i <= KEEP + 3; i++) createBackup(store, path, { prefix: 'manual', now: new Date(Date.now() - i * 60000) });
  const schedule = createSchedule(store, path); assert.ok(schedule.run());
  assert.equal(readdirSync(backupFolder(path)).filter(name => name.startsWith('manual-')).length, KEEP + 3);
}));

test('un respaldo con contenido roto no reemplaza la base ni deja restos', () => withFolder((path, folder) => {
  const store = openStore(path); store.mutate(s => { s.units[0].owner = 'Base actual'; }); const copy = createBackup(store, path); store.close();
  for (const [sql, why] of [["UPDATE entities SET data='{roto' WHERE collection='units'", 'JSON'], ["DELETE FROM documents WHERE name='settings'", 'settings']]) {
    const bad = join(folder, `${why}.sqlite`); copyFileSync(copy, bad); const db = new DatabaseSync(bad); db.exec(sql); db.close();
    assert.throws(() => restoreBackup(bad, path), /no se puede usar/);
    const current = openStore(path); try { assert.equal(current.read().units[0].owner, 'Base actual'); } finally { current.close(); }
    assert.ok(!readdirSync(folder).some(name => name.includes('incoming')));
  }
}));

test('restaurar no vuelve a responder mensajes que ya esperaban', () => withFolder(path => {
  let store = openStore(path); store.mutate(s => { s.inbox.push({ sourceId: 'wa_1', channel: 'whatsapp', status: 'queued', sender: '5493510000001', text: 'Hola' }); });
  const copy = createBackup(store, path); store.close(); restoreBackup(copy, path);
  store = openStore(path); try { const item = store.read().inbox.find(i => i.sourceId === 'wa_1'); assert.equal(item.status, 'failed'); assert.match(item.error, /respaldo/); } finally { store.close(); }
}));

test('restaurar devuelve datos y cuentas, sin revivir sesiones ni repetir envíos', () => withFolder((path, folder) => {
  let store = openStore(path); const staff = store.read().staff;
  const session = store.staffAuth.redeem(staff, { code: store.staffAuth.invite(staff[0]).code, username: 'admin', password: PASSWORD });
  const resident = store.auth.openSession('3001');
  store.mutate(s => { s.outbox.push({ id: 'out_1', type: 'trello', status: 'queued', payload: {} }, { id: 'out_2', type: 'trello', status: 'sent', payload: {} }); });
  const copy = createBackup(store, path);
  store.mutate(s => { s.units[0].owner = 'Cambio posterior'; }); store.close();
  const { previous } = restoreBackup(copy, path);
  store = openStore(path);
  try {
    const state = store.read();
    assert.equal(state.units[0].owner, seed().units[0].owner);
    assert.equal(state.outbox.find(o => o.id === 'out_1').status, 'uncertain'); assert.equal(state.outbox.find(o => o.id === 'out_2').status, 'sent');
    assert.equal(store.staffAuth.sessionFrom(session.token, staff), null); assert.equal(store.auth.sessionFrom(resident.token), null);
    assert.ok(store.staffAuth.login(staff, { username: 'admin', password: PASSWORD }));
  } finally { store.close(); }
  const kept = openStore(previous); try { assert.equal(kept.read().units[0].owner, 'Cambio posterior'); } finally { kept.close(); }
  const broken = join(folder, 'roto.sqlite'); writeFileSync(broken, 'esto no es una base');
  assert.throws(() => restoreBackup(broken, path), /no se puede usar/);
  // The main file is what broke: the restore still works and keeps it for repair.
  writeFileSync(path, 'dañada'); const second = restoreBackup(copy, path);
  assert.match(second.previous, /damaged$/); assert.ok(existsSync(second.previous)); assert.equal(checkBackup(path).units, seed().units.length);
}));

test('el comando de respaldo crea, lista, pide confirmación y no pisa una app abierta', async () => {
  await withServer(async ({ call, dbPath, base }) => {
    // Another port on purpose: what matters is whether the database is in use.
    const env = { ...process.env, PORT: String(Number(new URL(base).port) + 1) }; const script = ['scripts/backup.mjs', '--db', dbPath];
    const run = (...args) => spawnSync(process.execPath, [...script, ...args], { encoding: 'utf8', env });
    assert.ok((await call('/api/state')).json.backups.lastAt, 'el servidor hizo el primero al arrancar');
    assert.match(execFileSync(process.execPath, script, { encoding: 'utf8', env }), /Respaldo creado/);
    const [copy] = listBackups(dbPath); assert.match(run('--lista').stdout, /auto-/);
    assert.equal(run('--restaurar', copy.path).status, 2);
    const refused = run('--restaurar', copy.path, '--yes'); assert.equal(refused.status, 1); assert.match(refused.stderr, /Detenela/);
    assert.equal(run('--otra').status, 1);
  });
});

test('publicado y sin cuentas, solo acepta un código; un Host falso no abre el panel', async () => {
  await withServer(async ({ call, dbPath }) => {
    const outside = { Authorization: '', 'X-Forwarded-For': '203.0.113.9', 'X-Forwarded-Proto': 'https', Host: 'localhost' };
    const denied = await call('/api/state', { headers: outside });
    assert.equal(denied.status, 401); assert.equal(denied.json.login, 'accounts');
    assert.equal((await call('/', { headers: outside })).status, 200);
    assert.equal((await call('/api/access/invite', { method: 'POST', body: { staffId: 'staff_1' }, headers: outside })).status, 401);
    const code = /: ([A-Z2-9]{10})\n/.exec(execFileSync(process.execPath, ['scripts/access.mjs', 'staff_1', '--db', dbPath], { encoding: 'utf8' }))[1];
    const entered = await call('/api/access/redeem', { method: 'POST', body: { code, username: 'admin', password: PASSWORD }, headers: outside });
    assert.equal(entered.status, 200); assert.match(entered.setCookie[0], /; Secure$/);
    assert.equal((await call('/api/state', { headers: { ...outside, Cookie: entered.setCookie[0].split(';')[0] } })).status, 200);
  }, { APP_ADMIN_TOKEN: '' });
});

test('la clave compartida tampoco se puede adivinar por cabecera ni por cookie', async () => {
  await withServer(async ({ call }) => {
    for (const [origin, wrong] of [['198.51.100.8', i => ({ Authorization: `Bearer no${i}` })], ['198.51.100.9', i => ({ Authorization: '', Cookie: `consorcio_session=no${i}` })]]) {
      const headers = { 'X-Forwarded-For': origin };
      for (let i = 0; i < MAX_FAILURES; i++) assert.equal((await call('/api/state', { headers: { ...headers, ...wrong(i) } })).status, 401);
      assert.equal((await call('/api/state', { headers })).status, 429, 'ni siquiera con la clave correcta');
    }
    for (let i = 0; i <= MAX_FAILURES; i++) assert.equal((await call('/api/state', { headers: { Authorization: '', 'X-Forwarded-For': '198.51.100.10' } })).status, 401, 'abrir el panel sin clave no cuenta como intento');
  });
});

test('una clave vieja que se repite no deja afuera a quien tiene la nueva', async () => {
  await withServer(async ({ call }) => {
    for (const old of [{ Authorization: '', Cookie: 'consorcio_session=vieja' }, { Authorization: 'Bearer vieja' }]) {
      for (let i = 0; i <= MAX_FAILURES; i++) {
        const denied = await call('/api/state', { headers: old });
        assert.equal(denied.status, 401);
        if (old.Cookie) assert.match(denied.setCookie[0], /^consorcio_session=;.*Max-Age=0/, 'el navegador descarta la sesión vieja');
      }
    }
    const entered = await call('/api/login', { method: 'POST', body: { token: 'portal-test-token' }, headers: { Authorization: '' } });
    assert.equal(entered.status, 200);
    assert.equal((await call('/api/state', { headers: { Authorization: '', Cookie: entered.setCookie[0].split(';')[0] } })).status, 200);
  });
});

test('elegir un PIN inválido no cuenta como intento ni gasta el código; un código falso sí cuenta', async () => {
  await withServer(async ({ call, dbPath }) => {
    const store = openStore(dbPath); let code; try { ({ code } = store.auth.issueCode('3001')); } finally { store.close(); }
    const enter = body => call('/api/portal/login', { method: 'POST', body: { unitId: '3001', ...body }, headers: { 'X-Forwarded-For': '198.51.100.11' } });
    for (let i = 0; i <= MAX_FAILURES; i++) { const denied = await enter({ code, pin: i % 2 ? '123456' : '12' }); assert.equal(denied.status, 401); assert.match(denied.json.error, /PIN/); }
    assert.equal((await enter({ code, pin: '482915' })).status, 200);
    for (let i = 0; i < MAX_FAILURES; i++) assert.equal((await enter({ code: 'NADA', pin: '482915' })).status, 401);
    assert.equal((await enter({ code: 'NADA', pin: '482915' })).status, 429);
  });
});

test('oficina, códigos y portal comparten el límite por conexión', async () => {
  await withServer(async ({ call }) => {
    const attack = { 'X-Forwarded-For': '198.51.100.7' };
    const tries = [['/api/login', { token: 'no' }], ['/api/access/redeem', { code: 'NADA' }], ['/api/portal/login', { unitId: '3001', pin: '999999' }]];
    const send = (path, body, headers) => call(path, { method: 'POST', body, headers });
    for (let i = 0; i < MAX_FAILURES; i++) assert.notEqual((await send(...tries[i % 3], attack)).status, 429);
    for (const [path, body] of tries) assert.equal((await send(path, body, attack)).status, 429);
    const forged = await send('/api/login', { token: 'portal-test-token' }, { 'X-Forwarded-For': '192.0.2.1, 198.51.100.7' });
    assert.equal(forged.status, 429, 'ni la clave correcta ni un origen inventado saltean el freno');
    assert.equal((await send('/api/login', { token: 'portal-test-token' }, { 'X-Forwarded-For': '192.0.2.1' })).status, 200);
  });
});
