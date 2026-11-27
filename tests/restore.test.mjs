import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, backupEnvelope, validateState } from '../src/store.mjs';
import { parseBackup, restoreState } from '../src/restore.mjs';
import { createClaim } from '../src/domain.mjs';

const fixture = () => {
  const folder = mkdtempSync(join(tmpdir(), 'consorcio-restore-'));
  return { folder, db: join(folder, 'state.db'), snapshots: join(folder, 'backups'), cleanup: () => rmSync(folder, { recursive: true, force: true }) };
};

test('un respaldo exportado vuelve idéntico después de modificar la base', () => {
  const t = fixture();
  try {
    const store = openStore(t.db);
    const original = store.read();
    const payload = JSON.stringify(backupEnvelope(original));
    store.mutate(s => createClaim(s, { unitId: '3001', channel: 'office', text: 'Reclamo agregado después del respaldo' }, 'staff_1'));
    assert.notEqual(store.read().claims.length, original.claims.length);

    const result = restoreState(store, parseBackup(payload), { snapshotDir: t.snapshots });
    assert.deepEqual(store.read(), original);
    assert.equal(result.before.claims, original.claims.length + 1);
    assert.equal(result.after.claims, original.claims.length);
    assert.ok(result.snapshotPath.endsWith('.json'));
    store.close();
  } finally { t.cleanup(); }
});

test('un respaldo inválido se rechaza sin tocar el estado', () => {
  const t = fixture();
  try {
    const store = openStore(t.db);
    const before = store.read();
    assert.throws(() => parseBackup('{no es json'), /JSON válido/);
    assert.throws(() => parseBackup('{"data":{"claims":[]}}'), /no incluye la colección buildings/);
    assert.throws(() => validateState({ ...before, invoices: 'nada' }), /no incluye la colección invoices/);
    assert.deepEqual(store.read(), before);
    store.close();
  } finally { t.cleanup(); }
});

test('restaurar dos veces conserva ambos estados anteriores', () => {
  const t = fixture();
  try {
    const store = openStore(t.db);
    const original = store.read();
    restoreState(store, original, { snapshotDir: t.snapshots });
    restoreState(store, original, { snapshotDir: t.snapshots });
    assert.equal(readdirSync(t.snapshots).length, 2);
    store.close();
  } finally { t.cleanup(); }
});
