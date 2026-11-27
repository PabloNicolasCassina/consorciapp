#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../src/store.mjs';
import { parseBackup, restoreState, summary, defaultSnapshotDir } from '../src/restore.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const file = args.find(arg => !arg.startsWith('-'));
const confirmed = args.includes('--yes');
const dbFlag = args.indexOf('--db');
const dbPath = dbFlag >= 0 ? resolve(args[dbFlag + 1] || '') : resolve(root, 'data/consorcio.sqlite');

if (!file || args.includes('--help')) {
  console.error('Uso: node scripts/restore.mjs <respaldo.json> [--db ruta.sqlite] [--yes]');
  console.error('Sin --yes solo valida el respaldo y muestra qué haría.');
  process.exit(file ? 0 : 1);
}

const state = parseBackup(readFileSync(resolve(file), 'utf8'));
const incoming = summary(state);
console.log(`Respaldo válido: ${file}`);
console.log(`Destino: ${dbPath}`);
console.log(`Contenido: ${incoming.claims} reclamos, ${incoming.invoices} boletas, ${incoming.ledger} asientos, ${incoming.units} unidades, ${incoming.audit} eventos.`);

if (!confirmed) {
  console.log('No se escribió nada. Volvé a ejecutar con --yes para restaurar.');
  process.exit(2);
}

const store = openStore(dbPath);
try {
  const result = restoreState(store, state, { snapshotDir: defaultSnapshotDir(root) });
  console.log(`Estado anterior guardado en ${result.snapshotPath}`);
  console.log(`Restaurado: ${result.after.claims} reclamos, ${result.after.invoices} boletas, ${result.after.ledger} asientos, ${result.after.audit} eventos.`);
} finally {
  store.close();
}
