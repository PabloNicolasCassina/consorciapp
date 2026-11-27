import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.mjs';
import { portalState, portalClaim, portalNotice } from '../src/portal.mjs';
import { balance } from '../src/domain.mjs';

test('el portal muestra solo la unidad de la sesión', () => {
  const store = openStore(':memory:');
  try {
    const state = store.read();
    const own = portalState(state, '3001');
    assert.equal(own.unit.id, '3001');
    assert.deepEqual(own.invoices.map(i => i.id), ['FAC-202608-3001']);
    assert.deepEqual(own.claims.map(c => c.id).sort(), ['REC-1001']);
    assert.ok(own.entries.every(entry => state.ledger.find(l => l.id === entry.id).unitId === '3001'));
    assert.equal(own.balance, balance(state, '3001'));
    assert.ok(own.invoices[0].href.startsWith('/boletas/'));
    assert.ok(own.invoices[0].pdfHref.endsWith('.pdf'));
  } finally { store.close(); }
});

test('un reclamo del portal queda en la unidad de la sesión aunque el cuerpo pida otra', () => {
  const store = openStore(':memory:');
  try {
    const created = portalClaim(store, '3002', { unitId: '3001', status: 'resuelto', priority: 'critica', text: 'Pérdida de agua bajo la pileta de la cocina' });
    const claim = store.read().claims.find(c => c.id === created.id);
    assert.equal(claim.unitId, '3002');
    assert.equal(claim.channel, 'portal');
    assert.equal(claim.status, 'pendiente_autorizacion');
    assert.equal(claim.priority, 'alta');
    assert.ok(store.read().approvals.some(a => a.claimId === claim.id && a.status === 'pending'));
    assert.equal(store.read().claims.filter(c => c.unitId === '3001').length, 1);
  } finally { store.close(); }
});

test('un aviso de pago no acredita nada y queda pendiente de revisión', () => {
  const store = openStore(':memory:');
  try {
    const before = balance(store.read(), '3001');
    const notice = portalNotice(store, '3001', { unitId: '3003', amount: '100.000,01', date: '2026-10-05', reference: 'TRANSF-99' });
    const after = store.read();
    assert.equal(notice.status, 'pending_review');
    assert.equal(notice.amount, 10000001);
    assert.equal(after.paymentNotices.length, 1);
    assert.equal(after.paymentNotices[0].unitId, '3001');
    assert.equal(balance(after, '3001'), before);
    assert.ok(!after.ledger.some(entry => entry.description.includes('TRANSF-99')));
    assert.ok(!after.payments.some(payment => (payment.reference || '').includes('TRANSF-99')));
  } finally { store.close(); }
});

test('el mismo aviso repetido no se duplica', () => {
  const store = openStore(':memory:');
  try {
    const first = portalNotice(store, '3001', { amount: '15.000,00', date: '2026-10-06' });
    const second = portalNotice(store, '3001', { amount: '15.000,00', date: '2026-10-06' });
    assert.equal(first.id, second.id);
    assert.equal(store.read().paymentNotices.length, 1);
  } finally { store.close(); }
});

test('importes y fechas inválidas se rechazan sin tocar el estado', () => {
  const store = openStore(':memory:');
  try {
    const before = store.read();
    assert.throws(() => portalNotice(store, '3001', { amount: '0' }), /importe/);
    assert.throws(() => portalNotice(store, '3001', { amount: '10', date: '2026-02-30' }), /fecha/);
    assert.throws(() => portalNotice(store, '3001', { amount: '10', date: '2099-01-01' }), /futura/);
    assert.throws(() => portalClaim(store, '3001', { text: 'corto' }), /8 caracteres/);
    assert.throws(() => portalClaim(store, '9999', { text: 'Reclamo con unidad inexistente' }), /Unidad inexistente/);
    assert.deepEqual(store.read(), before);
  } finally { store.close(); }
});

test('el portal no expone acciones de oficina ni datos de otras unidades', () => {
  const store = openStore(':memory:');
  try {
    const state = store.read();
    const own = portalState(state, '4002');
    const serialized = JSON.stringify(own);
    assert.ok(!serialized.includes('3001'), 'no filtra identificadores de otras unidades');
    assert.ok(!('approvals' in own) && !('outbox' in own) && !('audit' in own));
    assert.deepEqual(Object.keys(own).sort(), ['balance', 'claims', 'entries', 'invoices', 'notices', 'unit']);
  } finally { store.close(); }
});
