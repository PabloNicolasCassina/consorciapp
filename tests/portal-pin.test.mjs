import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/store.mjs';
import { checkPin } from '../src/auth.mjs';

const folder = () => mkdtempSync(join(tmpdir(), 'consorcio-pin-'));
const PIN = '482915';

test('el PIN exige seis dígitos y rechaza los predecibles', () => {
  assert.equal(checkPin('482915'), '482915');
  assert.equal(checkPin('482 915'), '482915');
  for (const bad of ['12345', '1234567', '123456', '000000', '111111', '112233', '', 'abcdef']) {
    assert.throws(() => checkPin(bad), /PIN/);
  }
});

test('el primer acceso define el PIN y después se entra solo con el PIN', () => {
  const store = openStore(':memory:');
  try {
    assert.equal(store.auth.hasPin('3001'), false);
    assert.throws(() => store.auth.verifyPin('3001', PIN), /todavía no tiene PIN/);
    const { code } = store.auth.issueCode('3001');
    store.auth.redeemCode('3001', code);
    store.auth.setPin('3001', PIN);
    assert.equal(store.auth.hasPin('3001'), true);
    assert.equal(store.auth.verifyPin('3001', PIN), true);
    assert.equal(store.auth.hasPin('3002'), false, 'otra unidad no queda habilitada');
    assert.deepEqual(store.auth.credential('3001').hasPin, true);
    assert.ok(store.auth.credential('3001').lastLoginAt);
  } finally { store.close(); }
});

test('cinco PIN incorrectos bloquean sin borrar la credencial', () => {
  const store = openStore(':memory:');
  try {
    store.auth.setPin('3001', PIN);
    for (let intento = 0; intento < 5; intento++) assert.throws(() => store.auth.verifyPin('3001', '999999'), /PIN incorrecto/);
    assert.throws(() => store.auth.verifyPin('3001', PIN), /Demasiados intentos/);
    assert.equal(store.auth.hasPin('3001'), true, 'la credencial sigue existiendo');
    assert.throws(() => store.auth.verifyPin('3002', PIN), /todavía no tiene PIN/, 'no aplica a otras unidades');
  } finally { store.close(); }
});

test('un código de alta reemplaza un PIN olvidado', () => {
  const store = openStore(':memory:');
  try {
    store.auth.setPin('3001', PIN);
    const { code } = store.auth.issueCode('3001');
    store.auth.redeemCode('3001', code);
    store.auth.setPin('3001', '735102');
    assert.throws(() => store.auth.verifyPin('3001', PIN), /PIN incorrecto/);
    assert.equal(store.auth.verifyPin('3001', '735102'), true);
  } finally { store.close(); }
});

test('revocar sesiones cierra todos los dispositivos y conserva el PIN', () => {
  const store = openStore(':memory:');
  try {
    store.auth.setPin('3001', PIN);
    const a = store.auth.openSession('3001');
    const b = store.auth.openSession('3001');
    const other = store.auth.openSession('3002');
    assert.equal(store.auth.revokeSessions('3001'), 2);
    assert.equal(store.auth.sessionFrom(a.token), null);
    assert.equal(store.auth.sessionFrom(b.token), null);
    assert.equal(store.auth.sessionFrom(other.token).unitId, '3002');
    assert.equal(store.auth.verifyPin('3001', PIN), true);
  } finally { store.close(); }
});

test('la sesión dura 30 días y se renueva sola al usarla', () => {
  const store = openStore(':memory:');
  try {
    const fresh = store.auth.openSession('3001');
    const days = (new Date(fresh.expiresAt) - Date.now()) / 86400000;
    assert.ok(days > 29.9 && days <= 30, `esperaba 30 días, dio ${days}`);
    const kept = store.auth.openSession('3001');
    const again = store.auth.sessionFrom(kept.token);
    assert.equal(again.expiresAt, kept.expiresAt, 'una sesión reciente no se reescribe en cada request');
    const old = store.auth.openSession('3001', { hours: 48 });
    const renewed = store.auth.sessionFrom(old.token);
    const renewedDays = (new Date(renewed.expiresAt) - Date.now()) / 86400000;
    assert.ok(renewedDays > 29.9, 'una sesión con pocos días se extiende a 30');
  } finally { store.close(); }
});

test('el PIN no está en el estado y se guarda con sal, no en texto plano', () => {
  const dir = folder(); const path = join(dir, 'pin.db');
  try {
    const store = openStore(path);
    store.auth.setPin('3001', PIN);
    assert.ok(!JSON.stringify(store.read()).includes(PIN));
    store.close();
    const db = new DatabaseSync(path, { readOnly: true });
    const row = db.prepare('SELECT salt, pin_hash FROM auth_credentials').get();
    db.close();
    assert.match(row.salt, /^[a-f0-9]{32}$/);
    assert.match(row.pin_hash, /^[a-f0-9]{64}$/);
    assert.notEqual(row.pin_hash, PIN);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('dos unidades con el mismo PIN guardan hashes distintos', () => {
  const dir = folder(); const path = join(dir, 'salt.db');
  try {
    const store = openStore(path);
    store.auth.setPin('3001', PIN);
    store.auth.setPin('3002', PIN);
    store.close();
    const db = new DatabaseSync(path, { readOnly: true });
    const rows = db.prepare('SELECT salt, pin_hash FROM auth_credentials ORDER BY unit_id').all();
    db.close();
    assert.notEqual(rows[0].salt, rows[1].salt);
    assert.notEqual(rows[0].pin_hash, rows[1].pin_hash);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
