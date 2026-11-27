export function cents(value) {
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('Importe inválido');
  let s = String(value).trim().replace(/\$/g, '').replace(/\s/g, '');
  if (s.includes(',')) {
    if (!/^-?\d{1,3}(?:\.\d{3})*,\d{1,2}$/.test(s) && !/^-?\d+,\d{1,2}$/.test(s)) throw new Error('Usá un importe como 100.000,01');
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (/^-?\d{1,3}(?:\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(s)) throw new Error('El importe admite hasta dos decimales');
  const negative = s.startsWith('-');
  const [whole, fraction = ''] = s.replace('-', '').split('.');
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(result) || result > 1_000_000_000_000) throw new Error('Importe fuera de rango');
  return negative ? -result : result;
}

export const money = n => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(n / 100);
export const dateAR = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Cordoba', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d || new Date());
export function validDate(s) { if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false; const d = new Date(s + 'T12:00:00Z'); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; }
export function integer(n, min = 0, max = Number.MAX_SAFE_INTEGER) { if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error('Número inválido'); return n; }

// Largest remainder: shares sum exactly to expenses, before explicit identification adjustments.
export function prorate(total, units) {
  integer(total);
  if (!units.length || units.reduce((n, u) => n + integer(u.shareBps, 0, 10000), 0) !== 10000) throw new Error('Los porcentajes deben sumar 100%');
  const rows = units.map(u => ({ unitId: u.id, amount: Number(BigInt(total) * BigInt(u.shareBps) / 10000n), remainder: Number(BigInt(total) * BigInt(u.shareBps) % 10000n) }));
  let left = total - rows.reduce((n, r) => n + r.amount, 0);
  for (const row of [...rows].sort((a, b) => b.remainder - a.remainder || a.unitId.localeCompare(b.unitId))) if (left-- > 0) row.amount++;
  return rows.map(({ unitId, amount }) => ({ unitId, amount }));
}

export function identifyAmount(amount, unitCode) {
  integer(amount);
  if (!/^\d{2}$/.test(unitCode)) throw new Error('El código de centavos debe tener dos dígitos');
  const adjusted = Math.floor(amount / 100) * 100 + Number(unitCode);
  return { amount: adjusted, adjustment: adjusted - amount };
}

export function parseCSV(text) {
  if (text.length > 2_000_000) throw new Error('El archivo supera 2 MB');
  text = text.replace(/^\uFEFF/, '');
  const delimiter = text.split(/\r?\n/)[0].includes(';') ? ';' : ',';
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') { if (quoted && text[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted; }
    else if (char === delimiter && !quoted) { row.push(field); field = ''; }
    else if ((char === '\n' || char === '\r') && !quoted) { if (char === '\r' && text[i + 1] === '\n') i++; row.push(field); if (row.some(x => x.trim())) rows.push(row); row = []; field = ''; }
    else field += char;
  }
  if (quoted) throw new Error('CSV con comillas sin cerrar');
  row.push(field); if (row.some(x => x.trim())) rows.push(row);
  const headers = rows.shift()?.map(x => x.trim().toLowerCase());
  if (!headers || !['id', 'fecha', 'importe'].every(h => headers.includes(h))) throw new Error('El CSV necesita columnas id, fecha e importe');
  return rows.map((values, i) => {
    if (values.length !== headers.length) throw new Error(`Cantidad de columnas incorrecta en fila ${i + 2}`);
    return Object.fromEntries(headers.map((h, j) => [h, values[j].trim()]));
  });
}
