#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../src/store.mjs';
import { parseBackup, restoreState, summary } from '../src/restore.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = { file: null, dbPath: resolve(root, 'data/consorcio.sqlite'), confirmed: false, help: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--yes') { options.confirmed = true; continue; }
    if (arg === '--help' || arg === '-h') { options.help = true; continue; }
    if (arg === '--db') {
      const value = argv[++index];
      if (!value || value.startsWith('-')) fail('--db necesita una ruta de base');
      options.dbPath = resolve(value);
      continue;
    }
    if (arg.startsWith('-')) fail(`Opción desconocida: ${arg}`);
    if (options.file) fail('Indicá un solo archivo de respaldo');
    options.file = arg;
  }
  return options;
}

const usage = () => {
  console.error('Uso: node scripts/restore.mjs <respaldo.json> [--db ruta.sqlite] [--yes]');
  console.error('Sin --yes solo valida el respaldo y muestra qué haría. Sale con código 2.');
};

const options = parseArgs(process.argv.slice(2));
if (options.help) { usage(); process.exit(0); }
if (!options.file) { usage(); fail('Falta el archivo de respaldo'); }

let state;
try {
  state = parseBackup(readFileSync(resolve(options.file), 'utf8'));
} catch (e) {
  fail(e.message);
}

const incoming = summary(state);
console.log(`Respaldo válido: ${options.file}`);
console.log(`Destino: ${options.dbPath}`);
console.log(`Contenido: ${incoming.claims} reclamos, ${incoming.invoices} boletas, ${incoming.ledger} asientos, ${incoming.units} unidades, ${incoming.audit} eventos.`);

if (!options.confirmed) {
  console.log('No se escribió nada. Volvé a ejecutar con --yes para restaurar.');
  process.exit(2);
}

let store;
try {
  store = openStore(options.dbPath);
  const result = restoreState(store, state, { snapshotDir: resolve(dirname(options.dbPath), 'backups') });
  console.log(`Estado anterior guardado en ${result.snapshotPath}`);
  console.log(`Restaurado: ${result.after.claims} reclamos, ${result.after.invoices} boletas, ${result.after.ledger} asientos, ${result.after.audit} eventos.`);
} catch (e) {
  fail(e.message);
} finally {
  store?.close();
}
