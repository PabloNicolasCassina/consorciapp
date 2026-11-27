import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/store.mjs';
import { generateAccessCode, normalizeCode } from '../src/auth.mjs';

const folder = () => mkdtempSync(join(tmpdir(), 'consorcio-auth-'));

test('el código de acceso se usa una sola vez', () => {
  const store = openStore(':memory:');
  try {
    const { code } = store.auth.issueCode('3001');
    assert.match(code, /^[A-Z2-9]{10}$/);
    assert.equal(store.auth.redeemCode('3001', code), true);
    assert.throws(() => store.auth.redeemCode('3001', code), /ya fue usado/);
  } finally { store.close(); }
});

test('el código vence y no sirve para otra unidad', () => {
  const store = openStore(':memory:');
  try {
    const vencido = store.auth.issueCode('3001', { minutes: -1 });
    assert.throws(() => store.auth.redeemCode('3001', vencido.code), /venció/);
    const valido = store.auth.issueCode('3001');
    assert.throws(() => store.auth.redeemCode('3002', valido.code), /inválido o vencido/);
  } finally { store.close(); }
});

test('cinco intentos fallidos bloquean el acceso sin anular el código', () => {
  const store = openStore(':memory:');
  try {
    const { code } = store.auth.issueCode('3001');
    for (let intento = 0; intento < 5; intento++) assert.throws(() => store.auth.redeemCode('3001', 'ZZZZZZZZZZ'), /inválido/);
    assert.throws(() => store.auth.redeemCode('3001', code), /Demasiados intentos/);
    const nuevo = store.auth.issueCode('3001');
    assert.equal(store.auth.redeemCode('3001', nuevo.code), true);
  } finally { store.close(); }
});

test('emitir un código nuevo invalida el anterior', () => {
  const store = openStore(':memory:');
  try {
    const primero = store.auth.issueCode('3001');
    const segundo = store.auth.issueCode('3001');
    assert.throws(() => store.auth.redeemCode('3001', primero.code), /ya fue usado/);
    assert.equal(store.auth.redeemCode('3001', segundo.code), true);
  } finally { store.close(); }
});

test('la sesión se puede leer, vencer y cerrar', () => {
  const store = openStore(':memory:');
  try {
    const session = store.auth.openSession('3001');
    assert.deepEqual(store.auth.sessionFrom(session.token), { unitId: '3001', expiresAt: session.expiresAt });
    assert.equal(store.auth.closeSession(session.token), true);
    assert.equal(store.auth.sessionFrom(session.token), null);
    assert.equal(store.auth.closeSession(session.token), false);
    const vencida = store.auth.openSession('3001', { hours: -1 });
    assert.equal(store.auth.sessionFrom(vencida.token), null);
    assert.equal(store.auth.sessionFrom('token-inexistente'), null);
    assert.equal(store.auth.sessionFrom(''), null);
  } finally { store.close(); }
});

test('códigos y tokens quedan hasheados y fuera del estado exportable', () => {
  const dir = folder(); const path = join(dir, 'auth.db');
  try {
    const store = openStore(path);
    const { code } = store.auth.issueCode('3001');
    const session = store.auth.openSession('3001');
    const exported = JSON.stringify(store.read());
    assert.ok(!exported.includes(code), 'el código no aparece en el estado');
    assert.ok(!exported.includes(session.token), 'el token no aparece en el estado');
    store.close();

    const db = new DatabaseSync(path, { readOnly: true });
    const storedCode = db.prepare('SELECT code_hash FROM auth_codes').get().code_hash;
    const storedToken = db.prepare('SELECT token_hash FROM auth_sessions').get().token_hash;
    assert.match(storedCode, /^[a-f0-9]{64}$/);
    assert.match(storedToken, /^[a-f0-9]{64}$/);
    assert.notEqual(storedCode, code);
    assert.notEqual(storedToken, session.token);
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('los códigos generados no repiten y el normalizador tolera espacios y minúsculas', () => {
  const codes = new Set(Array.from({ length: 200 }, () => generateAccessCode()));
  assert.equal(codes.size, 200);
  const code = generateAccessCode();
  assert.equal(normalizeCode(` ${code.toLowerCase()} `), code);
});
