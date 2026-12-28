// Display order for the panel, the portal and the invoice detail.
export const EXPENSE_CATEGORIES = {
  sueldos: 'Sueldos y cargas sociales',
  servicios: 'Servicios públicos',
  abonos: 'Abonos y contratos',
  mantenimiento: 'Mantenimiento y reparaciones',
  limpieza: 'Limpieza',
  seguros: 'Seguros',
  administracion: 'Honorarios de administración',
  impuestos: 'Impuestos y tasas',
  bancarios: 'Gastos bancarios',
  otros: 'Otros gastos',
};
export const isCategory = key => Object.hasOwn(EXPENSE_CATEGORIES, key);

// Issued periods lock their expenses, so reading them live always matches what was issued.
export function expenseDetail(s, buildingId, period) {
  const expenses = s.expenses.filter(x => x.buildingId === buildingId && x.period === period);
  const sum = items => items.reduce((n, x) => n + x.amount, 0);
  const groups = Object.entries(EXPENSE_CATEGORIES).flatMap(([category, label]) => {
    // Expenses recorded before categories existed belong to the fallback group.
    const items = expenses.filter(x => (isCategory(x.category) ? x.category : 'otros') === category);
    if (!items.length) return [];
    return [{ category, label, totalCents: sum(items), items: items.map(x => ({ description: x.description, supplier: x.supplier || '', receipt: x.receipt || '', amountCents: x.amount })) }];
  });
  return { totalCents: sum(expenses), groups };
}
