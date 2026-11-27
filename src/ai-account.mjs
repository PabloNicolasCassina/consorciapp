import { account } from './domain.mjs';
import { money } from './money.mjs';

// Models receive presentation values, never raw integer cents to reinterpret.
export function accountForAssistant(state, unitId) {
  const data = account(state, unitId);
  return {
    currency: 'ARS',
    instruction: 'Copiar los importes tal como aparecen, ya están expresados en pesos argentinos. No convertir ni recalcular.',
    unit: { id: data.unit.id, label: data.unit.label },
    building: { name: data.building.name },
    balance: money(data.balance),
    pendingUnidentifiedPayments: state.payments.some(p => p.buildingId === data.unit.buildingId && p.status === 'pending'),
    entries: data.entries.map(e => ({ date: e.date, period: e.period, type: e.type, description: e.description, amount: money(e.amount) })),
    invoices: data.invoices.map(i => ({ id: i.id, period: i.period, due1: i.due1, due2: i.due2, total: money(i.totalCents), secondDueTotal: money(i.secondCents) })),
  };
}

export function renderAccountForAssistant(data) {
  return `Cuenta de la unidad ${data.unit.id} · ${data.building.name}\nSaldo registrado: ${data.balance}\n\nMovimientos:\n${data.entries.map(e => `${e.date} · ${e.description}: ${e.amount}`).join('\n') || 'Sin movimientos.'}\n\nBoletas emitidas:\n${data.invoices.map(i => `${i.id} · período ${i.period} · ${i.total} · primer vencimiento ${i.due1} · segundo vencimiento ${i.due2}: ${i.secondDueTotal}`).join('\n') || 'Sin boletas.'}\n\n${data.pendingUnidentifiedPayments ? 'Hay ingresos pendientes de identificación; el saldo puede requerir actualización.' : 'No hay ingresos pendientes de identificación registrados.'}\nUn comprobante por sí solo no confirma acreditación.`;
}
