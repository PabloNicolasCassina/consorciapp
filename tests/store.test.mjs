import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { seed, openStore } from '../src/store.mjs';
import { createClaim, updateClaim } from '../src/domain.mjs';

const folder = () => mkdtempSync(join(tmpdir(), 'consorcio-store-'));
const rowsOf = (path, collection) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare('SELECT id, data FROM entities WHERE collection=? ORDER BY position').all(collection); }
  finally { db.close(); }
};

test('una base con el documento único anterior se migra sin perder nada', () => {
  const dir = folder(); const path = join(dir, 'legacy.db');
  const original = seed();
  try {
    const legacy = new DatabaseSync(path);
    legacy.exec('CREATE TABLE state (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)');
    legacy.prepare('INSERT INTO state VALUES(1,?)').run(JSON.stringify(original));
    legacy.close();

    const store = openStore(path);
    assert.deepEqual(store.read(), original);
    store.close();

    const db = new DatabaseSync(path, { readOnly: true });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
    assert.ok(tables.includes('state_legacy'), 'la tabla anterior se conserva renombrada');
    assert.ok(!tables.includes('state'), 'la tabla anterior no se vuelve a leer');
    assert.equal(db.prepare("SELECT value FROM meta WHERE name='schema_version'").get().value, '2');
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('una migración que no coincide no reemplaza la base', () => {
  const dir = folder(); const path = join(dir, 'broken.db');
  try {
    const legacy = new DatabaseSync(path);
    legacy.exec('CREATE TABLE state (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)');
    legacy.prepare('INSERT INTO state VALUES(1,?)').run(JSON.stringify({ claims: [] }));
    legacy.close();
    assert.throws(() => openStore(path), /No se pudo migrar/);
    const db = new DatabaseSync(path, { readOnly: true });
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name='state'").get(), 'la tabla original sigue intacta');
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('editar un reclamo no reescribe las boletas guardadas', () => {
  const dir = folder(); const path = join(dir, 'rows.db');
  try {
    const store = openStore(path);
    const invoicesBefore = rowsOf(path, 'invoices');
    const ledgerBefore = rowsOf(path, 'ledger');
    store.mutate(s => updateClaim(s, 'REC-1002', { status: 'en_atencion' }, 'staff_1'));
    store.mutate(s => createClaim(s, { unitId: '3001', channel: 'office', text: 'Reclamo nuevo desde la oficina' }, 'staff_1'));
    assert.deepEqual(rowsOf(path, 'invoices'), invoicesBefore);
    assert.deepEqual(rowsOf(path, 'ledger'), ledgerBefore);
    store.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('el orden de los reclamos y de la auditoría sobrevive al cierre', () => {
  const dir = folder(); const path = join(dir, 'order.db');
  try {
    const store = openStore(path);
    store.mutate(s => createClaim(s, { unitId: '3002', channel: 'office', text: 'Primer reclamo de la tarde' }, 'staff_1'));
    store.mutate(s => createClaim(s, { unitId: '3002', channel: 'office', text: 'Segundo reclamo de la tarde' }, 'staff_1'));
    const expected = store.read().claims.map(c => c.id);
    const newest = store.read().claims[0].id;
    const lastAudit = store.read().audit.at(-1).detail;
    store.close();

    const reopened = openStore(path);
    assert.deepEqual(reopened.read().claims.map(c => c.id), expected);
    assert.equal(reopened.read().claims[0].id, newest);
    assert.equal(reopened.read().audit.at(-1).detail, lastAudit);
    reopened.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
