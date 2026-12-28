import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { seed, openStore } from '../src/store.mjs';
import * as d from '../src/domain.mjs';
import { expenseDetail } from '../src/expenses.mjs';
import { portalState } from '../src/portal.mjs';
import { invoicePDF, invoiceLines } from '../src/pdf.mjs';
import { withServer } from './support/server.mjs';

const PUMP = { buildingId: '30', period: '2026-09', category: 'mantenimiento', description: 'Reparación de bomba', supplier: 'Hidráulica Sur', receipt: 'FC-B 0001-00001234', amount: '100.000,00' };
const DUES = { buildingId: '30', period: '2026-09', due1: '2099-10-20', due2: '2099-10-30' };
const texts = (state, invoiceId) => invoiceLines(state, invoiceId).flat().map(line => line.value);

// The seeded period is still open; close it so a new one can be issued.
function readyToIssue() {
  const s = seed();
  d.closePeriod(s, '30:2026-08', 'staff_2', '2026-09-21');
  return s;
}
function issued(expenses = [PUMP]) {
  const s = readyToIssue();
  for (const expense of expenses) d.addExpense(s, expense, 'staff_2');
  d.issueLiquidation(s, DUES, 'staff_2');
  return s;
}

test('un gasto guarda rubro, proveedor y comprobante', () => {
  const s = seed();
  const expense = d.addExpense(s, { ...PUMP, supplier: '  Hidráulica Sur ' }, 'staff_2');
  assert.equal(expense.category, 'mantenimiento');
  assert.equal(expense.supplier, 'Hidráulica Sur');
  assert.equal(expense.receipt, 'FC-B 0001-00001234');
  assert.equal(expense.amount, 10000000);
});

test('un gasto sin rubro va a Otros gastos y un rubro desconocido se rechaza', () => {
  const s = seed();
  const { category, supplier, receipt, ...legacy } = PUMP;
  assert.equal(d.addExpense(s, legacy, 'staff_2').category, 'otros');
  for (const unknown of ['inventado', 'constructor']) assert.throws(() => d.addExpense(s, { ...PUMP, category: unknown }, 'staff_2'), /rubro/i);
  assert.equal(s.expenses.length, 1);
});

test('corregir un gasto antes de emitir cambia solo lo pedido y queda auditado', () => {
  const s = seed();
  const expense = d.addExpense(s, PUMP, 'staff_2');
  d.updateExpense(s, expense.id, { amount: '120.000,00' }, 'staff_2');
  const saved = s.expenses.find(x => x.id === expense.id);
  assert.equal(saved.amount, 12000000);
  assert.equal(saved.supplier, 'Hidráulica Sur');
  assert.equal(saved.createdAt, expense.createdAt);
  assert.match(s.audit.at(-1).detail, /100\.000,00.*120\.000,00/);
  assert.throws(() => d.updateExpense(s, expense.id, { amount: '0' }, 'staff_2'), /positivo/);
  assert.throws(() => d.updateExpense(s, expense.id, { amount: '1,00' }, 'staff_3'), /permisos/);
  assert.throws(() => d.updateExpense(s, 'exp_inexistente', { amount: '1,00' }, 'staff_2'), /inexistente/);
  assert.equal(s.expenses[0].amount, 12000000, 'los rechazos no cambian el gasto');
});

test('eliminar un gasto antes de emitir lo saca del total y deja registro', () => {
  const s = readyToIssue();
  d.addExpense(s, PUMP, 'staff_2');
  const mistake = d.addExpense(s, { ...PUMP, description: 'Cargado dos veces', amount: '50.000,00' }, 'staff_2');
  assert.throws(() => d.deleteExpense(s, mistake.id, 'staff_3'), /permisos/);
  d.deleteExpense(s, mistake.id, 'staff_2');
  assert.equal(d.previewLiquidation(s, DUES).totalExpenses, 10000000);
  assert.match(s.audit.at(-1).detail, /Cargado dos veces.*50\.000,00/);
  assert.throws(() => d.deleteExpense(s, mistake.id, 'staff_2'), /inexistente/);
});

test('un gasto ya liquidado no se corrige, no se elimina ni recibe otros', () => {
  const s = issued();
  const [expense] = s.expenses;
  assert.throws(() => d.updateExpense(s, expense.id, { amount: '1,00' }, 'staff_2'), /ya está liquidado/);
  assert.throws(() => d.updateExpense(s, expense.id, { period: '2026-10' }, 'staff_2'), /ya está liquidado/);
  assert.throws(() => d.deleteExpense(s, expense.id, 'staff_2'), /ya está liquidado/);
  const next = d.addExpense(s, { ...PUMP, period: '2026-10' }, 'staff_2');
  assert.throws(() => d.updateExpense(s, next.id, { period: '2026-09' }, 'staff_2'), /ya está liquidado/);
  assert.equal(next.period, '2026-10');
  assert.equal(s.expenses.length, 2);
});

test('el detalle agrupa por rubro, suma el total y admite gastos anteriores sin rubro', () => {
  const s = seed();
  d.addExpense(s, PUMP, 'staff_2');
  d.addExpense(s, { ...PUMP, category: 'servicios', description: 'Luz', amount: '30.000,00' }, 'staff_2');
  d.addExpense(s, { ...PUMP, description: 'Cerrajería', amount: '20.000,00' }, 'staff_2');
  d.addExpense(s, { ...PUMP, buildingId: '40' }, 'staff_2');
  s.expenses.push({ id: 'exp_old', buildingId: '30', period: '2026-09', description: 'Anterior', amount: 100, createdAt: 'x' });
  const detail = expenseDetail(s, '30', '2026-09');
  assert.equal(detail.totalCents, 15000100);
  assert.deepEqual(detail.groups.map(g => [g.label, g.totalCents, g.items.length]), [
    ['Servicios públicos', 3000000, 1], ['Mantenimiento y reparaciones', 12000000, 2], ['Otros gastos', 100, 1],
  ]);
});

test('la boleta detalla gastos, proveedor, comprobante y participación', () => {
  const s = issued([PUMP, { ...PUMP, category: 'servicios', description: 'Luz de espacios comunes', supplier: 'Distribuidora', amount: '30.000,00' }]);
  const invoice = s.invoices.find(x => x.id === 'FAC-202609-3001');
  const lines = texts(s, invoice.id);
  for (const expected of ['Mantenimiento y reparaciones', 'Servicios públicos', 'Reparación de bomba', 'Hidráulica Sur · FC-B 0001-00001234']) assert.ok(lines.includes(expected), expected);
  assert.ok(lines.some(x => /25,00\s?%/.test(x)), 'muestra la participación');
  s.units.find(u => u.id === '3001').shareBps = 1000;
  assert.deepEqual(texts(s, invoice.id), lines, 'cambiar el porcentaje después no altera la boleta emitida');
});

test('una lista larga de gastos sigue en otra página sin perder ninguno', async () => {
  const s = issued(Array.from({ length: 70 }, (_, i) => ({ ...PUMP, description: `Gasto ${i + 1}`, amount: '1.000,00' })));
  const pages = invoiceLines(s, 'FAC-202609-3001');
  assert.ok(pages.length > 2);
  const all = pages.flat();
  for (let i = 1; i <= 70; i++) assert.equal(all.filter(line => line.value === `Gasto ${i}`).length, 1);
  assert.ok(all.every(line => line.y >= 40), 'nada queda fuera de la hoja');
  assert.equal((await PDFDocument.load(await invoicePDF(s, 'FAC-202609-3001'))).getPageCount(), pages.length);
});

test('una boleta sin gastos detallados conserva una sola página', async () => {
  const s = seed();
  assert.equal((await PDFDocument.load(await invoicePDF(s, 'FAC-202608-3001'))).getPageCount(), 1);
  assert.ok(texts(s, 'FAC-202608-3001').includes('VERSIÓN DE PRUEBA - DATOS FICTICIOS'));
});

test('la leyenda de prueba se decide al emitir y no cambia boletas anteriores', () => {
  const s = readyToIssue();
  s.settings.testInvoices = false;
  d.addExpense(s, PUMP, 'staff_2');
  d.issueLiquidation(s, DUES, 'staff_2');
  const marked = id => texts(s, id).some(x => /VERSIÓN DE PRUEBA/.test(x));
  assert.equal(marked('FAC-202609-3001'), false);
  assert.equal(marked('FAC-202608-3001'), true);
  s.settings.testInvoices = true;
  assert.equal(marked('FAC-202609-3001'), false);
});

test('corregir otro dato de un gasto conserva el importe exacto', () => {
  const s = seed();
  const expense = d.addExpense(s, PUMP, 'staff_2');
  for (const amount of [1, 10, 100, 1999, 100000, 12345678, 99999999999]) {
    expense.amount = amount;
    d.updateExpense(s, expense.id, { supplier: `Proveedor ${amount}` }, 'staff_2');
    assert.equal(expense.amount, amount);
    assert.equal(expense.supplier, `Proveedor ${amount}`);
  }
});

test('la boleta web y el PDF muestran el vencimiento con el mismo formato', async () => {
  await withServer(async ({ call }) => {
    const { invoices } = (await call('/api/state')).json;
    const invoice = invoices[0];
    const [year, month, day] = invoice.due1.split('-');
    const page = await call(`/boletas/${invoice.portalToken}`);
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(`Primer vencimiento: ${day}/${month}/${year}`), page.text);
    assert.ok(!page.text.includes(invoice.due1));
    assert.ok(texts(seed(), seed().invoices[0].id).includes(`Primer vencimiento: ${seed().invoices[0].due1.split('-').reverse().join('/')}`));
  });
});

test('el portal entrega el detalle de cada boleta sin datos internos', () => {
  const s = issued();
  const [current, previous] = portalState(s, '3001').invoices;
  assert.equal(current.shareBps, 2500);
  assert.equal(current.expenses.totalCents, 10000000);
  assert.deepEqual(current.expenses.groups[0].items, [{ description: 'Reparación de bomba', supplier: 'Hidráulica Sur', receipt: 'FC-B 0001-00001234', amountCents: 10000000 }]);
  assert.deepEqual(previous.expenses.groups, []);
});

test('la corrección y la eliminación sobreviven al cierre de la base', () => {
  const folder = mkdtempSync(join(tmpdir(), 'consorcio-gastos-'));
  try {
    const path = join(folder, 'gastos.sqlite');
    const store = openStore(path);
    const keep = store.mutate(s => d.addExpense(s, PUMP, 'staff_2'));
    const drop = store.mutate(s => d.addExpense(s, PUMP, 'staff_2'));
    store.mutate(s => d.updateExpense(s, keep.id, { category: 'seguros' }, 'staff_2'));
    store.mutate(s => d.deleteExpense(s, drop.id, 'staff_2'));
    store.close();
    const reopened = openStore(path);
    try { assert.deepEqual(reopened.read().expenses.map(x => [x.id, x.category]), [[keep.id, 'seguros']]); } finally { reopened.close(); }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('gastos por HTTP: rubros publicados, corrección, eliminación, permisos y leyenda', async () => {
  await withServer(async ({ call }) => {
    const send = (path, body, method = 'POST') => call(path, { method, body: { actor: 'staff_2', ...body } });
    const created = await send('/api/expenses', PUMP);
    assert.equal(created.status, 201, created.text);
    const path = `/api/expenses/${created.json.id}`;
    assert.equal((await send(path, { actor: 'staff_3', amount: '1,00' }, 'PATCH')).status, 403);
    assert.equal((await send(path, { amount: '90.000,00' }, 'PATCH')).json.amount, 9000000);
    assert.equal((await send('/api/expenses/exp_nada', { amount: '1,00' }, 'PATCH')).status, 404);
    const state = (await call('/api/state')).json;
    assert.equal(state.expenseCategories.servicios, 'Servicios públicos');
    assert.equal(state.expenses[0].amount, 9000000);
    assert.equal((await send('/api/expenses/delete', { id: created.json.id, actor: 'staff_3' })).status, 403);
    assert.equal((await send('/api/expenses/delete', { id: created.json.id })).status, 200);
    assert.equal((await call('/api/state')).json.expenses.length, 0);
    assert.equal((await send('/api/settings', { actor: 'staff_1', testInvoices: false })).status, 200);
    assert.equal((await call('/api/state')).json.settings.testInvoices, false);
    assert.ok(!(await call('/api/backup')).text.includes('expenseCategories'), 'los rubros no se guardan en el respaldo');
  });
});
