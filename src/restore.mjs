import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { backupEnvelope, validateState, now } from './store.mjs';

// A backup is only useful if it can come back. Parsing accepts the export
// envelope written by /api/backup and also a bare state object.
export function parseBackup(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new Error('El archivo no es JSON válido'); }
  const state = parsed && typeof parsed === 'object' && 'data' in parsed ? parsed.data : parsed;
  return validateState(state);
}

export function restoreState(store, state, { snapshotDir }) {
  validateState(state);
  const before = store.read();
  mkdirSync(snapshotDir, { recursive: true });
  const snapshotPath = join(snapshotDir, `pre-restore-${now().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.json`);
  writeFileSync(snapshotPath, JSON.stringify(backupEnvelope(before)), { mode: 0o600, flag: 'wx' });
  store.replace(state);
  const after = store.read();
  return {
    snapshotPath,
    before: summary(before),
    after: summary(after),
  };
}

export function summary(state) {
  return {
    claims: state.claims.length,
    invoices: state.invoices.length,
    ledger: state.ledger.length,
    buildings: state.buildings.length,
    units: state.units.length,
    audit: state.audit.length,
  };
}

export const defaultSnapshotDir = root => resolve(root, 'data/backups');
