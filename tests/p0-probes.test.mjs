import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openStore, seed, backupEnvelope } from '../src/store.mjs';
import { restoreState } from '../src/restore.mjs';
import { updateClaim } from '../src/domain.mjs';

const folder = () => mkdtempSync(join(tmpdir(), 'consorcio-durable-'));
const cli = fileURLToPath(new URL('../scripts/restore.mjs', import.meta.url));

test('S3: el respaldo previo queda junto a la base y contiene el estado anterior', () => {
  const dir = folder(); const db = join(dir, 'state.db');
  try {
    const store = openStore(db);
    const before = store.read();
    const result = restoreState(store, before, { snapshotDir: join(dirname(db), 'backups') });
    assert.equal(dirname(result.snapshotPath), join(dirname(db), 'backups'));
    assert.deepEqual(JSON.parse(readFileSync(result.snapshotPath, 'utf8')).data, before);
    store.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('S3: la CLI valida sin escribir (exit 2) y restaura con --yes (exit 0)', () => {
  const dir = folder(); const db = join(dir, 'cli.sqlite'); const backup = join(dir, 'backup.json');
  try {
    const seeded = seed(); seeded.claims[0].revision = 9;
    writeFileSync(backup, JSON.stringify(backupEnvelope(seeded)));
    const dry = spawnSync(process.execPath, [cli, backup, '--db', db], { encoding: 'utf8' });
    assert.equal(dry.status, 2);
    assert.ok(!existsSync(db), 'sin --yes no se crea ni toca la base');
    const run = spawnSync(process.execPath, [cli, backup, '--db', db, '--yes'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(readdirSync(join(dir, 'backups')).length, 1);
    const store = openStore(db);
    assert.deepEqual(store.read(), seeded);
    store.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('S4/S6: una migración rechazada deja la fila state byte a byte y sin filas parciales', () => {
  const dir = folder(); const path = join(dir, 'broken.db');
  try {
    const legacy = new DatabaseSync(path);
    legacy.exec('CREATE TABLE state (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)');
    const original = JSON.stringify({ claims: [] });
    legacy.prepare('INSERT INTO state VALUES(1,?)').run(original);
    legacy.close();
    assert.throws(() => openStore(path), /No se pudo migrar/);
    const db = new DatabaseSync(path, { readOnly: true });
    const row = db.prepare('SELECT data FROM state WHERE id=1').get();
    assert.equal(row.data, original);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM entities').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM documents').get().c, 0);
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('S5: la revisión de un reclamo sigue creciendo después de reabrir la base', () => {
  const dir = folder(); const path = join(dir, 'rev.db');
  try {
    let store = openStore(path);
    const first = store.mutate(s => updateClaim(s, 'REC-1002', { status: 'en_atencion' }, 'staff_1'));
    store.close();
    store = openStore(path);
    const second = store.mutate(s => updateClaim(s, 'REC-1002', { priority: 'alta' }, 'staff_1'));
    const keys = store.read().outbox.filter(x => x.type === 'trello' && x.payload.claimId === 'REC-1002').map(x => x.key);
    assert.equal(second.revision, first.revision + 1);
    assert.equal(new Set(keys).size, 2);
    store.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('S3: la CLI rechaza opciones mal formadas sin escribir nada', () => {
  const dir = folder(); const db = join(dir, 'copy.sqlite');
  try {
    const missing = spawnSync(process.execPath, [cli, '--db'], { encoding: 'utf8' });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /--db necesita una ruta/);
    const noValue = spawnSync(process.execPath, [cli, '--yes', '--db', db], { encoding: 'utf8' });
    assert.equal(noValue.status, 1);
    assert.match(noValue.stderr, /Falta el archivo de respaldo/);
    const unknown = spawnSync(process.execPath, [cli, 'respaldo.json', '--forcer'], { encoding: 'utf8' });
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Opción desconocida/);
    assert.ok(!existsSync(db));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('S3: un respaldo inválido falla con una línea, sin stack trace', () => {
  const dir = folder(); const backup = join(dir, 'roto.json');
  try {
    writeFileSync(backup, '{no es json');
    const run = spawnSync(process.execPath, [cli, backup], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /^Error: El archivo no es JSON válido/m);
    assert.doesNotMatch(run.stderr, /at file:|at Object\.|at Module\./);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
