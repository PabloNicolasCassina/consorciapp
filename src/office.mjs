import { existsSync, rmSync } from 'node:fs';
import { restoreBackup } from './backup.mjs';
import { audit, openStore, seed } from './store.mjs';

export const DATABASE_EXISTS = 'DATABASE_EXISTS';

// Only the shape and the default settings come from the sample data, never a record.
export function emptyOffice({ name, phone }) {
  const cleanName = String(name ?? '').trim().slice(0, 100); const cleanPhone = String(phone ?? '').replace(/\D/g, '');
  if (!cleanName) throw new Error('Indicá el nombre de quien administra');
  if (!/^\d{10,15}$/.test(cleanPhone)) throw new Error('Indicá el WhatsApp con código de país, por ejemplo 5493511234567');
  const state = Object.fromEntries(Object.entries(seed()).map(([key, value]) => [key, Array.isArray(value) ? [] : value]));
  state.staff.push({ id: 'staff_1', name: cleanName, phone: cleanPhone, role: 'admin', active: true });
  state.settings.office = true;
  audit(state, 'Oficina creada sin datos de ejemplo', cleanName);
  return state;
}

// An existing database is only replaced on request, through the same path as a
// restore: it must not be in use, and the previous one is kept.
export function createOffice(path, { name, phone, replace = false }) {
  const state = emptyOffice({ name, phone });
  const exists = existsSync(path);
  if (exists && !replace) throw Object.assign(new Error(`Ya existe la base ${path}. No se cambió nada.`), { code: DATABASE_EXISTS });
  const draft = `${path}.nueva`; const clean = () => { for (const suffix of ['', '-wal', '-shm']) rmSync(draft + suffix, { force: true }); };
  clean();
  let previous;
  try {
    const store = openStore(draft); try { store.replace(state); } finally { store.close(); }
    ({ previous } = restoreBackup(draft, path));
  } finally { clean(); }
  const store = openStore(path);
  try { return { previous, ...store.staffAuth.invite(state.staff[0]) }; } finally { store.close(); }
}
