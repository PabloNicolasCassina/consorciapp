import test from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../src/store.mjs';
import * as d from '../src/domain.mjs';
import { dateAR } from '../src/money.mjs';
import { portalState } from '../src/portal.mjs';

const REASON = 'Intereses acreditados por el banco';
// Due dates must be in the future when the preview runs, so they are far from the period.
const NEXT = { buildingId: '30', period: '2026-11', due1: '2027-11-10', due2: '2027-11-20' };

function withPayment(date, { closed = true } = {}) {
  const s = seed();
  if (closed) d.closePeriod(s, '30:2026-08', 'staff_2', '2026-10-01');
  d.importPayments(s, { buildingId: '30', csv: `id;fecha;importe\nMOV;${date};100,00` }, 'staff_2');
  d.addExpense(s, { buildingId: '30', period: '2026-11', description: 'Mantenimiento', amount: '1000' }, 'staff_2');
  return { s, p: s.payments[0] };
}

test('descartar un ingreso ajeno destraba la liquidación sin tocar la cuenta corriente', () => {
  const { s, p } = withPayment('2026-10-15');
  assert.throws(() => d.previewLiquidation(s, NEXT), /pendientes/);
  const ledger = structuredClone(s.ledger);
  d.discardPayment(s, { id: p.id, reason: REASON }, 'staff_2');
  assert.equal(p.status, 'discarded');
  assert.equal(p.discardReason, REASON);
  assert.equal(p.discardedBy, 'staff_2');
  assert.deepEqual(s.ledger, ledger);
  assert.equal(d.previewLiquidation(s, NEXT).rows.length, 4);
  assert.equal(s.audit.at(-1).action, 'Ingreso descartado');
  assert.match(s.audit.at(-1).detail, /MOV.*Intereses/);
  const again = d.importPayments(s, { buildingId: '30', csv: 'id;fecha;importe\nMOV;2026-10-15;100,00' }, 'staff_2');
  assert.equal(again.duplicates, 1, 'reimportar el extracto no revive el movimiento');
});

test('un ingreso descartado no impide cerrar el período', () => {
  const { s, p } = withPayment('2026-09-15', { closed: false });
  assert.throws(() => d.closePeriod(s, '30:2026-08', 'staff_2', '2026-10-01'), /sin identificar/);
  d.discardPayment(s, { id: p.id, reason: REASON }, 'staff_2');
  assert.equal(d.closePeriod(s, '30:2026-08', 'staff_2', '2026-10-01').status, 'closed');
});

test('un descarte equivocado se corrige imputando el pago', () => {
  const { s, p } = withPayment('2026-10-15');
  d.discardPayment(s, { id: p.id, reason: REASON }, 'staff_2');
  d.postPayment(s, p.id, '3001', 'staff_2');
  assert.equal(p.status, 'posted');
  assert.equal(p.discardReason, undefined);
  assert.throws(() => d.discardPayment(s, { id: p.id, reason: REASON }, 'staff_2'), /pendiente/);
});

test('un ingreso de un período cerrado se acredita hoy como ajuste y conserva el cierre', () => {
  const { s, p } = withPayment('2026-09-15');
  const closed = structuredClone(s.periods[0]);
  const before = d.balance(s, '3001');
  const atCutoff = d.balance(s, '3001', closed.cutoff);
  d.creditLatePayment(s, { id: p.id, unitId: '3001', reason: 'El banco lo informó tarde' }, 'staff_2');
  const entry = s.ledger.at(-1);
  assert.equal(entry.type, 'adjustment');
  assert.equal(entry.amount, -10000);
  assert.equal(entry.date, dateAR());
  assert.equal(entry.paymentId, p.id);
  assert.match(entry.description, /MOV.*2026-09-15.*informó tarde/);
  assert.equal(p.status, 'posted');
  assert.equal(p.unitId, '3001');
  assert.equal(d.balance(s, '3001'), before - 10000);
  assert.equal(d.balance(s, '3001', closed.cutoff), atCutoff);
  assert.deepEqual(s.periods[0], closed);
  assert.equal(d.previewLiquidation(s, NEXT).rows.length, 4);
  assert.throws(() => d.creditLatePayment(s, { id: p.id, unitId: '3001', reason: 'El banco lo informó tarde' }, 'staff_2'), /ya está imputado/);
});

test('el ajuste solo vale para períodos cerrados y unidades del mismo consorcio', () => {
  const open = withPayment('2026-10-15');
  assert.throws(() => d.creditLatePayment(open.s, { id: open.p.id, unitId: '3001', reason: REASON }, 'staff_2'), /período cerrado/);
  const late = withPayment('2026-09-15');
  assert.throws(() => d.creditLatePayment(late.s, { id: late.p.id, unitId: '4001', reason: REASON }, 'staff_2'), /mismo consorcio/);
  assert.equal(late.p.status, 'pending');
});

test('ambas acciones exigen motivo y permisos contables', () => {
  const { s, p } = withPayment('2026-09-15');
  for (const reason of [undefined, '', '   corto   ']) {
    assert.throws(() => d.discardPayment(s, { id: p.id, reason }, 'staff_2'), /motivo/);
    assert.throws(() => d.creditLatePayment(s, { id: p.id, unitId: '3001', reason }, 'staff_2'), /motivo/);
  }
  assert.throws(() => d.discardPayment(s, { id: p.id, reason: REASON }, 'staff_3'), /permisos/);
  assert.throws(() => d.creditLatePayment(s, { id: p.id, unitId: '3001', reason: REASON }, 'staff_3'), /permisos/);
  assert.equal(p.status, 'pending');
});

test('marcar un aviso como revisado no acredita nada y el vecino ve el estado', () => {
  const s = seed();
  const notice = d.notifyPayment(s, { unitId: '3001', amount: '100,00', date: '2026-10-01' }, 'portal:3001');
  const ledger = structuredClone(s.ledger);
  assert.throws(() => d.reviewNotice(s, notice.id, 'staff_3'), /permisos/);
  d.reviewNotice(s, notice.id, 'staff_2');
  assert.equal(notice.status, 'reviewed');
  assert.equal(notice.reviewedBy, 'staff_2');
  assert.deepEqual(s.ledger, ledger);
  assert.equal(portalState(s, '3001').notices[0].status, 'reviewed');
  assert.equal(s.audit.at(-1).action, 'Aviso de pago revisado');
  assert.throws(() => d.reviewNotice(s, notice.id, 'staff_2'), /ya fue revisado/);
  assert.throws(() => d.reviewNotice(s, 'notice_x', 'staff_2'), /inexistente/);
});
