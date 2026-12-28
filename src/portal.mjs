import { balance, createClaim, notifyPayment } from './domain.mjs';
import { expenseDetail } from './expenses.mjs';

// Every portal entry point receives the unit resolved from the session, never
// from the request body, so a resident cannot address another unit.
function unitOf(state, unitId) {
  const unit = state.units.find(u => u.id === unitId);
  if (!unit) throw Object.assign(new Error('Unidad inexistente'), { status: 404 });
  return unit;
}

export function portalState(state, unitId) {
  const unit = unitOf(state, unitId);
  const building = state.buildings.find(b => b.id === unit.buildingId) || { id: unit.buildingId, name: '', address: '' };
  const entries = state.ledger
    .filter(entry => entry.unitId === unitId)
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
  const invoices = state.invoices
    .filter(invoice => invoice.unitId === unitId)
    .sort((a, b) => b.period.localeCompare(a.period));
  const claims = state.claims
    .filter(claim => claim.unitId === unitId)
    .map(claim => ({ id: claim.id, title: claim.title, status: claim.status, priority: claim.priority, createdAt: claim.createdAt, updatedAt: claim.updatedAt, messages: claim.messages.length }));
  return {
    unit: { id: unit.id, name: unit.name, owner: unit.owner, building: { id: building.id, name: building.name, address: building.address } },
    balance: balance(state, unitId),
    entries: entries.map(entry => ({ id: entry.id, date: entry.date, description: entry.description, amount: entry.amount })),
    invoices: invoices.map(invoice => ({ id: invoice.id, period: invoice.period, due1: invoice.due1, due2: invoice.due2, firstCents: invoice.totalCents, secondCents: invoice.secondCents, issuedAt: invoice.issuedAt, currentCents: invoice.currentCents, shareBps: invoice.shareBps ?? null, expenses: expenseDetail(state, invoice.buildingId, invoice.period), href: `/boletas/${invoice.portalToken}`, pdfHref: `/boletas/${invoice.portalToken}.pdf` })),
    claims,
    notices: state.paymentNotices.filter(notice => notice.unitId === unitId).map(notice => ({ id: notice.id, amount: notice.amount, date: notice.date, status: notice.status, reference: notice.reference, createdAt: notice.createdAt })),
  };
}

export function portalClaim(store, unitId, input = {}) {
  const text = String(input.text ?? '').trim();
  if (text.length < 8) throw new Error('Contanos un poco más: el reclamo necesita al menos 8 caracteres');
  if (text.length > 10000) throw new Error('El reclamo es demasiado largo');
  return store.mutate(state => {
    const unit = unitOf(state, unitId);
    const result = createClaim(state, { unitId, channel: 'portal', sender: unit.email, text, title: input.title }, `portal:${unitId}`);
    return { id: result.claim.id, status: result.claim.status, priority: result.claim.priority, duplicate: result.duplicate };
  });
}

export function portalNotice(store, unitId, input = {}) {
  return store.mutate(state => {
    unitOf(state, unitId);
    const notice = notifyPayment(state, { unitId, amount: input.amount, date: input.date, reference: input.reference, note: input.note }, `portal:${unitId}`);
    return { id: notice.id, status: notice.status, amount: notice.amount, date: notice.date };
  });
}
