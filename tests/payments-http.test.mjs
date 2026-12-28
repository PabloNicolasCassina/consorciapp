import test from 'node:test';
import assert from 'node:assert/strict';
import { withServer } from './support/server.mjs';

const REASON = 'Intereses acreditados por el banco';
const post = (call, path, body, actor = 'staff_2') => call(path, { method: 'POST', body: { actor, ...body } });
const readState = async call => (await call('/api/state')).json;

// AJENO is dated after any possible cutoff, so closing the period leaves it open.
async function importPayments(call) {
  const imported = await post(call, '/api/payments/import', { buildingId: '30', csv: 'id;fecha;importe\nVIEJO;2026-08-15;100,00\nAJENO;2099-01-15;50,00' });
  assert.equal(imported.status, 200, imported.text);
  const { payments } = await readState(call);
  return { late: payments.find(p => p.bankId === 'VIEJO'), foreign: payments.find(p => p.bankId === 'AJENO') };
}

test('descartar por HTTP exige motivo y permiso, y repetirlo devuelve 409', async () => {
  await withServer(async ({ call }) => {
    const { foreign } = await importPayments(call);
    assert.equal((await post(call, '/api/payments/discard', { id: foreign.id })).status, 400);
    assert.equal((await post(call, '/api/payments/discard', { id: foreign.id, reason: REASON }, 'staff_3')).status, 403);
    assert.equal((await readState(call)).payments.find(p => p.id === foreign.id).status, 'pending');
    const done = await post(call, '/api/payments/discard', { id: foreign.id, reason: REASON });
    assert.equal(done.status, 200);
    assert.equal(done.json.status, 'discarded');
    assert.equal((await post(call, '/api/payments/discard', { id: foreign.id, reason: REASON })).status, 409);
  });
});

test('el estado indica qué pagos caen en un período cerrado y el ajuste no se repite', async () => {
  await withServer(async ({ call }) => {
    const { late, foreign } = await importPayments(call);
    assert.equal(late.inClosedPeriod, false);
    const credit = { id: late.id, unitId: '3001', reason: REASON };
    assert.equal((await post(call, '/api/payments/credit', credit)).status, 400, 'el período sigue abierto');
    for (const p of [late, foreign]) assert.equal((await post(call, '/api/payments/discard', { id: p.id, reason: REASON })).status, 200);
    const closed = await post(call, '/api/periods/close', { id: '30:2026-08' });
    assert.equal(closed.status, 200, closed.text);

    const { payments, ledger } = await readState(call);
    assert.equal(payments.find(p => p.id === late.id).inClosedPeriod, true);
    assert.equal(payments.find(p => p.id === foreign.id).inClosedPeriod, false);
    assert.equal((await post(call, '/api/payments/post', { id: late.id, unitId: '3001' })).status, 400);
    assert.equal((await post(call, '/api/payments/credit', { ...credit, reason: 'corto' })).status, 400);
    assert.equal((await post(call, '/api/payments/credit', credit, 'staff_3')).status, 403);
    assert.equal((await readState(call)).ledger.length, ledger.length, 'los rechazos no mueven la cuenta corriente');

    assert.equal((await post(call, '/api/payments/credit', credit)).status, 200);
    assert.equal((await post(call, '/api/payments/credit', credit)).status, 409);
    assert.equal((await readState(call)).ledger.length, ledger.length + 1);
    const backup = await call('/api/backup');
    assert.ok(!backup.text.includes('inClosedPeriod'), 'el indicador se calcula, no se guarda');
  });
});
