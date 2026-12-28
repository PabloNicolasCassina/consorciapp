import { id, now, audit } from './store.mjs';
import { cents, money, prorate, identifyAmount, parseCSV, validDate, dateAR, integer } from './money.mjs';
import { EXPENSE_CATEGORIES, isCategory } from './expenses.mjs';
import { SPECIALTIES, isActive, pickProvider, suggestSpecialty } from './providers.mjs';

export function requireStaff(s, staffId, roles = ['admin', 'operator', 'accountant']) {
  const staff = s.staff.find(x => x.id === staffId && x.active);
  if (!staff || !roles.includes(staff.role)) throw Object.assign(new Error('No tenés permisos para esta acción'), { status: 403 });
  return staff;
}
export function setStaffActive(s, staffId, active, actor) {
  requireStaff(s, actor, ['admin']);
  const staff = s.staff.find(x => x.id === staffId); if (!staff) throw Object.assign(new Error('Persona inexistente'), { status: 404 });
  if (typeof active !== 'boolean') throw new Error('Indicá si la persona está activa');
  // Whoever acts is an active administrator, so at least one always remains.
  if (staff.id === actor && !active) throw new Error('No podés darte de baja a vos mismo');
  if (staff.active !== active) { staff.active = active; audit(s, active ? 'Persona reactivada' : 'Persona dada de baja', staff.name, actor); }
  return staff;
}
const financial = (s, actor) => requireStaff(s, actor, ['admin', 'accountant']);
// Monotonic per-claim revision. Outbox keys must stay unique even when two edits
// land in the same millisecond, which an ISO timestamp alone cannot guarantee.
function touch(claim) { claim.updatedAt = now(); claim.revision = (claim.revision || 0) + 1; return claim; }
export function balance(s, unitId, through = '9999-12-31') { return s.ledger.filter(x => x.unitId === unitId && x.date <= through).reduce((n, x) => n + x.amount, 0); }
export function account(s, unitId) {
  const unit = s.units.find(u => u.id === unitId); if (!unit) throw new Error('Unidad no encontrada');
  return { unit, building: s.buildings.find(b => b.id === unit.buildingId), balance: balance(s, unitId), entries: s.ledger.filter(x => x.unitId === unitId).sort((a, b) => a.date.localeCompare(b.date)), invoices: s.invoices.filter(x => x.unitId === unitId) };
}
export function queue(s, type, payload, key) {
  if (key && s.outbox.some(x => x.key === key)) return s.outbox.find(x => x.key === key);
  const item = { id: id('send'), type, payload, key, status: 'queued', attempts: 0, createdAt: now() }; s.outbox.push(item); return item;
}

// `gas` needs word boundaries: "gastos" is the most common word in this domain.
const SEVERE = /inundaci[oó]n|inundad|agua.*(?:entrando|sale|sale del)|p[eé]rdida.*agua|filtraci[oó]n|\bgas\b|incendio|chispa/i;
const CRITICAL = /(?:olor|huel[eo]|fuga|p[eé]rdida|escape|filtraci[oó]n).{0,30}\bgas\b|incendio|chispas|agua.{0,40}(?:cables|tablero el[eé]ctrico)/i;
const SEVERE_REASON = 'Se detectó un posible incidente que requiere revisión prioritaria de la oficina.';

export function createClaim(s, input, actor = 'cliente') {
  const unit = s.units.find(u => u.id === input.unitId); if (!unit) throw new Error('Seleccioná una unidad válida');
  const text = String(input.text || '').trim(); if (text.length < 8 || text.length > 10000) throw new Error('El reclamo debe tener entre 8 y 10.000 caracteres');
  if (!['whatsapp', 'gmail', 'office', 'portal'].includes(input.channel)) throw new Error('Canal inválido');
  const received = input.sourceId && s.inbox.find(x => x.sourceId === input.sourceId && x.channel === input.channel);
  if (received?.claimId) return { duplicate: true, claim: s.claims.find(c => c.id === received.claimId) };
  let claim;
  const severe = SEVERE.test(text);
  if (input.claimId) {
    claim = s.claims.find(x => x.id === input.claimId && x.unitId === unit.id);
    if (!claim) throw new Error('Ese reclamo no corresponde a esta unidad');
    claim.messages.push({ text, channel: input.channel, at: now() }); touch(claim);
    if (claim.status === 'resuelto') claim.status = 'nuevo';
    // New information can raise the priority; lowering it is an office decision.
    if (severe && claim.priority === 'normal') { claim.priority = 'alta'; claim.priorityReason = SEVERE_REASON; }
  } else {
    claim = { id: `REC-${Math.max(1000, ...s.claims.map(c => Number(c.id.split('-')[1]) || 0)) + 1}`, unitId: unit.id, channel: input.channel, sender: input.sender || unit.phone, title: String(input.title || text.split(/[.!?\n]/)[0]).slice(0, 90), description: text, priority: severe ? 'alta' : 'normal', priorityReason: severe ? SEVERE_REASON : 'Sin indicadores de urgencia en el texto; prioridad revisable.', status: 'nuevo', assignee: null, createdAt: now(), updatedAt: now(), revision: 1, trelloId: null, trelloUrl: null, messages: [{ text, channel: input.channel, at: now() }] };
    s.claims.unshift(claim);
  }
  if (received) received.claimId = claim.id;
  else if (input.sourceId) s.inbox.push({ sourceId: input.sourceId, channel: input.channel, claimId: claim.id, at: now() });
  if (CRITICAL.test(text)) {
    claim.priority = 'critica';
    claim.priorityReason = 'Indicador de posible riesgo inmediato. Requiere intervención humana y no se agenda automáticamente.';
  }
  queue(s, 'trello', { claimId: claim.id }, `trello:${claim.id}:rev:${claim.revision}`);
  audit(s, input.claimId ? 'Reclamo actualizado' : 'Reclamo registrado', `${claim.id} · ${unit.id} · ${input.channel}`, actor);
  if (s.settings.autoPlumbingApproval !== false && /inundaci[oó]n|inundad|filtraci[oó]n|p[eé]rdida.*agua|agua.*entrando/i.test(text) && claim.priority !== 'critica') {
    const provider = pickProvider(s, 'Plomería');
    if (provider) prepareApproval(s, claim.id, provider.id, 'regla:incidente-de-agua');
  }
  return { claim, duplicate: false };
}

export function updateClaim(s, claimId, input, actor) {
  requireStaff(s, actor);
  const c = s.claims.find(x => x.id === claimId); if (!c) throw new Error('Reclamo inexistente');
  if (input.status !== undefined) {
    if (!['nuevo', 'en_atencion', 'pendiente_autorizacion', 'esperando_cliente', 'resuelto'].includes(input.status)) throw new Error('Estado inválido');
    c.status = input.status;
  }
  if (input.assignee !== undefined) { if (input.assignee && !s.staff.some(x => x.id === input.assignee && x.active)) throw new Error('Responsable inválido'); c.assignee = input.assignee || null; }
  if (input.priority !== undefined) { if (!['normal', 'alta', 'critica'].includes(input.priority)) throw new Error('Prioridad inválida'); c.priority = input.priority; }
  touch(c); queue(s, 'trello', { claimId }, `trello:${claimId}:rev:${c.revision}`); audit(s, 'Reclamo editado', claimId, actor); return c;
}

export function requireActive(provider) {
  if (!provider || !isActive(provider)) throw Object.assign(new Error('El proveedor está dado de baja; elegí otro en una nueva solicitud'), { status: 409 });
}
function providerFields(s, input, current) {
  const name = String(input.name || '').trim().slice(0, 100); if (!name) throw new Error('Ingresá el nombre del proveedor');
  if (!SPECIALTIES.includes(input.specialty)) throw new Error('Seleccioná una especialidad válida');
  const phone = String(input.phone || '').replace(/\D/g, ''); if (!/^\d{10,15}$/.test(phone)) throw new Error('Número inválido: usá código de país y número');
  // One person can cover two trades, so only the same number for the same trade is a duplicate.
  if (s.providers.some(p => p !== current && p.phone === phone && p.specialty === input.specialty)) throw new Error('Ese número ya está registrado para esa especialidad');
  return { name, specialty: input.specialty, phone, consent: !!input.consent, active: input.active !== false };
}
export function addProvider(s, input, actor) {
  requireStaff(s, actor, ['admin']);
  const p = { id: id('provider'), ...providerFields(s, { ...input, active: true }) };
  s.providers.push(p); audit(s, 'Proveedor agregado', `${p.name} · ${p.specialty}`, actor); return p;
}
export function updateProvider(s, providerId, input, actor) {
  requireStaff(s, actor, ['admin']);
  const p = s.providers.find(x => x.id === providerId); if (!p) throw Object.assign(new Error('Proveedor inexistente'), { status: 404 });
  const wasActive = isActive(p);
  Object.assign(p, providerFields(s, { ...p, ...input }, p));
  audit(s, wasActive === p.active ? 'Proveedor actualizado' : p.active ? 'Proveedor reactivado' : 'Proveedor dado de baja', `${p.name} · ${p.specialty}`, actor); return p;
}
// A starting point for the office, never a request by itself.
export function suggestProvider(s, claim) {
  const specialty = suggestSpecialty([claim.title, ...claim.messages.map(m => m.text)].join('\n'));
  return { specialty, providerId: (specialty && pickProvider(s, specialty)?.id) || null };
}

export function requestApproval(s, claimId, providerId, actor) {
  requireStaff(s, actor, ['admin', 'operator']);
  return prepareApproval(s, claimId, providerId, actor);
}
function prepareApproval(s, claimId, providerId, actor) {
  const claim = s.claims.find(x => x.id === claimId); const provider = s.providers.find(x => x.id === providerId);
  if (!claim || !provider) throw new Error('Reclamo o proveedor inexistente');
  requireActive(provider);
  for (const a of s.approvals) if (a.status === 'pending' && a.expiresAt < now()) a.status = 'expired';
  const existing = s.approvals.find(x => x.claimId === claimId && x.providerId === providerId && ['pending', 'approved'].includes(x.status));
  if (existing) {
    if (existing.status === 'pending' && claim.status !== 'pendiente_autorizacion') {
      claim.status = 'pendiente_autorizacion'; touch(claim);
      queue(s, 'trello', { claimId }, `trello:${claimId}:approval:${existing.id}:restored:rev:${claim.revision}`);
      audit(s, 'Espera de autorización restablecida', `${claimId} · ${existing.id}`, actor);
    }
    return existing;
  }
  const a = { id: id('approval'), claimId, providerId, status: 'pending', scope: `Contactar a ${provider.name} para pedir disponibilidad. No autoriza gastos ni trabajos.`, createdAt: now(), expiresAt: new Date(Date.now() + 86400000).toISOString(), actor: null };
  s.approvals.unshift(a); claim.status = 'pendiente_autorizacion'; claim.updatedAt = now();
  queue(s, 'trello', { claimId }, `trello:${claimId}:approval:${a.id}`);
  queue(s, 'employee_group', { approvalId: a.id, text: `AUTORIZACIÓN ${a.id}\n${claim.id} · Unidad ${claim.unitId}\n${claim.title}\n${a.scope}\nResponder: AUTORIZAR ${a.id} o RECHAZAR ${a.id}` }, `approval:${a.id}`);
  audit(s, 'Autorización solicitada', `${claimId} · ${provider.name}`, actor); return a;
}
export function decideApproval(s, approvalId, decision, actor) {
  const staff = requireStaff(s, actor, ['admin']);
  if (!['approve', 'reject'].includes(decision)) throw new Error('Decisión inválida');
  const a = s.approvals.find(x => x.id === approvalId); if (!a) throw new Error('Autorización inexistente');
  if (a.status !== 'pending') throw Object.assign(new Error('La solicitud ya fue respondida'), { status: 409 });
  if (a.expiresAt < now()) throw Object.assign(new Error('La autorización venció; creá una nueva solicitud'), { status: 409 });
  if (decision === 'approve') requireActive(s.providers.find(x => x.id === a.providerId));
  a.status = decision === 'approve' ? 'approved' : 'rejected'; a.actor = staff.id; a.decidedAt = now();
  const c = s.claims.find(x => x.id === a.claimId); c.status = 'en_atencion'; touch(c);
  queue(s, 'trello', { claimId: c.id }, `trello:${c.id}:decision:${a.id}`);
  if (decision === 'approve') {
    const provider = s.providers.find(x => x.id === a.providerId); const unit = s.units.find(x => x.id === c.unitId); const building = s.buildings.find(x => x.id === unit.buildingId);
    queue(s, 'provider_contact', { approvalId, to: provider.phone, providerId: provider.id, text: `Hola ${provider.name}. Administración de ${building.name}, ${building.address}. Solicitamos disponibilidad para revisar: ${c.title}, ${unit.name}. Referencia ${c.id}. Por favor confirmar horario y presupuesto; este mensaje no autoriza gastos.` }, `provider:${approvalId}`);
  }
  audit(s, decision === 'approve' ? 'Contacto autorizado' : 'Contacto rechazado', `${a.claimId} · ${a.scope}`, actor); return a;
}

// Collections reminders for units with a registered balance. Delivery stays
// honest: the item is queued with the message text and only a configured
// WhatsApp integration can send it.
export function prepareReminders(s, input, actor) {
  financial(s, actor);
  const building = s.buildings.find(b => b.id === input.buildingId);
  if (!building) throw new Error('Consorcio inválido');
  const today = dateAR();
  const queued = [];
  for (const unit of s.units.filter(u => u.buildingId === building.id)) {
    const outstanding = balance(s, unit.id);
    if (outstanding <= 0) continue;
    const invoice = s.invoices.filter(i => i.unitId === unit.id).sort((a, b) => b.period.localeCompare(a.period))[0];
    const period = invoice?.period || today.slice(0, 7);
    const key = `reminder:${unit.id}:${period}:${today}`;
    if (s.outbox.some(o => o.key === key)) continue;
    const lines = [
      `Hola ${unit.owner}. Expensas ${period} · Unidad ${unit.id} · ${building.name}.`,
      `Saldo registrado: ${money(outstanding)}.`,
    ];
    if (invoice) lines.push(`Primer vencimiento ${invoice.due1} · Segundo vencimiento ${invoice.due2}.`);
    if (unit.transferAlias) lines.push(`Transferencias: ${unit.transferAlias}.`);
    lines.push('Si ya transferiste, avisá desde el portal del vecino para que la oficina lo revise.');
    queue(s, 'payment_reminder', { unitId: unit.id, invoiceId: invoice?.id || null, period, outstanding, to: unit.phone, text: lines.join('\n') }, key);
    queued.push({ unitId: unit.id, outstanding });
  }
  audit(s, 'Recordatorios preparados', `${building.id} · ${queued.length} unidades`, actor);
  return { buildingId: building.id, queued: queued.length, units: queued };
}

export function suggestPayment(s, p) {
  const units = s.units.filter(u => u.buildingId === p.buildingId);
  const aliasMatches = p.alias ? units.filter(u => u.aliasVerified && u.transferAlias.toLowerCase() === p.alias.toLowerCase()) : [];
  const payerMatches = p.payerId ? units.filter(u => u.payerId && u.payerId === p.payerId) : [];
  if (aliasMatches.length > 1 || payerMatches.length > 1) return { confidence: 'review', candidates: [...new Set([...aliasMatches, ...payerMatches].map(u => u.id))], reason: 'El identificador corresponde a más de una unidad' };
  if (aliasMatches.length === 1 && payerMatches.length === 1 && aliasMatches[0].id !== payerMatches[0].id) return { confidence: 'review', candidates: [aliasMatches[0].id, payerMatches[0].id], reason: 'Alias y pagador señalan unidades diferentes' };
  if (aliasMatches.length === 1) return { confidence: 'exact', candidates: [aliasMatches[0].id], reason: 'Referencia de destino verificada y única en este consorcio' };
  if (payerMatches.length === 1) return { confidence: 'exact', candidates: [payerMatches[0].id], reason: 'Identificador de pagador previamente asociado a una única unidad' };
  const suffix = String(p.amount % 100).padStart(2, '0');
  const suggested = units.filter(u => u.code === suffix && s.invoices.some(inv => inv.unitId === u.id && (p.amount === inv.totalCents || p.amount === inv.secondCents)));
  return suggested.length ? { confidence: 'review', candidates: suggested.map(x => x.id), reason: 'Coincide importe y terminación; falta confirmar identidad del pagador' } : { confidence: 'unidentified', candidates: [], reason: p.amount % 100 === 0 ? 'Pago redondeado sin identificador suficiente' : 'Sin coincidencias suficientes' };
}

export function importPayments(s, input, actor) {
  financial(s, actor); if (!s.buildings.some(b => b.id === input.buildingId)) throw new Error('Consorcio inválido');
  const rows = parseCSV(input.csv); const result = { imported: 0, duplicates: 0, ignored: 0 };
  for (const row of rows) {
    if (!row.id || !validDate(row.fecha)) throw new Error('Cada movimiento necesita id y fecha válida YYYY-MM-DD');
    const amount = cents(row.importe); if (amount <= 0) { result.ignored++; continue; }
    const old = s.payments.find(x => x.buildingId === input.buildingId && x.bankId === row.id);
    if (old) { if (old.amount !== amount || old.date !== row.fecha) throw new Error(`El movimiento ${row.id} ya existe con otros datos`); result.duplicates++; continue; }
    const p = { id: id('pay'), bankId: row.id, buildingId: input.buildingId, date: row.fecha, amount, payer: row.pagador || '', payerId: row.identificador || '', alias: row.alias || '', reference: row.referencia || '', status: 'pending', unitId: null, importedAt: now() };
    Object.assign(p, suggestPayment(s, p)); s.payments.push(p); result.imported++;
  }
  audit(s, 'Extracto importado', `${result.imported} ingresos · ${result.duplicates} duplicados · ${result.ignored} débitos omitidos`, actor); return result;
}

// A vecino notice is intent, not proof: it never touches the ledger or the
// balance. Imputation still comes from the bank extract.
export function notifyPayment(s, input, actor) {
  const unit = s.units.find(u => u.id === input.unitId); if (!unit) throw new Error('Unidad inválida');
  const amount = cents(input.amount); if (amount <= 0) throw new Error('Indicá el importe que transferiste');
  const date = input.date || dateAR();
  if (!validDate(date)) throw new Error('La fecha del aviso no es válida');
  if (date > dateAR()) throw new Error('El aviso no puede tener una fecha futura');
  const existing = s.paymentNotices.find(n => n.unitId === unit.id && n.amount === amount && n.date === date && n.status === 'pending_review');
  if (existing) return existing;
  const notice = { id: id('notice'), unitId: unit.id, amount, date, reference: String(input.reference || '').trim().slice(0, 100), note: String(input.note || '').trim().slice(0, 500), channel: 'portal', status: 'pending_review', createdAt: now() };
  s.paymentNotices.push(notice);
  audit(s, 'Aviso de pago recibido', `${unit.id} · ${money(amount)} · ${date}`, actor);
  return notice;
}

export function reviewNotice(s, noticeId, actor) {
  financial(s, actor); const notice = s.paymentNotices.find(n => n.id === noticeId); if (!notice) throw new Error('Aviso inexistente');
  if (notice.status !== 'pending_review') throw Object.assign(new Error('El aviso ya fue revisado'), { status: 409 });
  notice.status = 'reviewed'; notice.reviewedBy = actor; notice.reviewedAt = now();
  audit(s, 'Aviso de pago revisado', `${notice.unitId} · ${money(notice.amount)} · ${notice.date}`, actor); return notice;
}

// V1 policy: approved percentage, prorated to outstanding balance at the first due date;
// payments on the due date are on time. The cutoff and policy are visible to the accountant.
export function assessSurcharges(s, buildingId, through) {
  for (const inv of s.invoices.filter(i => i.buildingId === buildingId && i.due1 < through)) {
    // A closed period keeps its snapshot: it is never assessed again.
    if (s.periods.some(x => x.id === `${inv.buildingId}:${inv.period}` && x.status === 'closed')) continue;
    if (s.ledger.some(l => l.invoiceId === inv.id && l.type === 'surcharge')) continue;
    const outstanding = Math.max(0, balance(s, inv.unitId, inv.due1));
    const proportional = inv.totalCents > 0 ? Math.round(inv.surchargeCents * Math.min(outstanding, inv.totalCents) / inv.totalCents) : 0;
    if (proportional <= 0) continue;
    s.ledger.push({ id: id('ledger'), unitId: inv.unitId, period: inv.period, type: 'surcharge', amount: proportional, description: 'Recargo por saldo impago al primer vencimiento', date: new Date(new Date(inv.due1 + 'T12:00:00Z').getTime() + 86400000).toISOString().slice(0, 10), invoiceId: inv.id });
  }
}
// The panel receives this result through /api/state instead of repeating the rule.
export const inClosedPeriod = (s, p) => s.periods.some(x => x.buildingId === p.buildingId && x.status === 'closed' && p.date <= x.cutoff);
function markPosted(p, unitId, actor) {
  p.status = 'posted'; p.unitId = unitId; p.postedBy = actor; p.postedAt = now();
  // Posting is also how a mistaken discard is corrected; the audit log keeps both steps.
  delete p.discardReason; delete p.discardedBy; delete p.discardedAt;
}
export function postPayment(s, paymentId, unitId, actor) {
  financial(s, actor); const p = s.payments.find(x => x.id === paymentId); const unit = s.units.find(u => u.id === unitId);
  if (!p || !unit || unit.buildingId !== p.buildingId) throw new Error('Pago y unidad deben pertenecer al mismo consorcio');
  if (p.status === 'posted') throw Object.assign(new Error('El pago ya está imputado'), { status: 409 });
  if (inClosedPeriod(s, p)) throw new Error('El pago afecta un período cerrado. Acreditalo como ajuste con fecha de hoy; no se modifica el cierre.');
  markPosted(p, unitId, actor);
  s.ledger.push({ id: id('ledger'), unitId, period: p.date.slice(0, 7), type: 'payment', amount: -p.amount, description: `Transferencia ${p.bankId} · ${p.payer}`, date: p.date, paymentId: p.id });
  // Recalculate open-period surcharges because earlier bank transactions can arrive out of order.
  const openInvoiceIds = s.invoices.filter(i => i.buildingId === p.buildingId && !s.periods.some(x => x.id === `${i.buildingId}:${i.period}` && x.status === 'closed')).map(i => i.id);
  s.ledger = s.ledger.filter(l => l.type !== 'surcharge' || !openInvoiceIds.includes(l.invoiceId));
  const latestPaymentDate = s.payments.filter(x => x.buildingId === p.buildingId && x.status === 'posted').reduce((date, x) => x.date > date ? x.date : date, p.date);
  assessSurcharges(s, p.buildingId, latestPaymentDate);
  audit(s, 'Pago imputado', `${p.bankId} → ${unitId} · ${money(p.amount)}`, actor); return p;
}
function requiredReason(value) {
  const reason = String(value ?? '').trim();
  if (reason.length < 10) throw new Error('Explicá el motivo con al menos 10 caracteres');
  return reason.slice(0, 200);
}
// Income that is not a unit payment (interest, transfers between own accounts).
// The movement is kept so that importing the same extract again does not revive it.
export function discardPayment(s, input, actor) {
  financial(s, actor); const p = s.payments.find(x => x.id === input.id); if (!p) throw new Error('Movimiento inexistente');
  if (p.status !== 'pending') throw Object.assign(new Error('Solo se puede descartar un movimiento pendiente'), { status: 409 });
  p.discardReason = requiredReason(input.reason); p.status = 'discarded'; p.discardedBy = actor; p.discardedAt = now();
  audit(s, 'Ingreso descartado', `${p.bankId} · ${money(p.amount)} · ${p.discardReason}`, actor); return p;
}
// A late movement cannot change a closed period: it is credited as an adjustment
// dated today, so the closing snapshot and its surcharges stay as they were.
export function creditLatePayment(s, input, actor) {
  financial(s, actor); const p = s.payments.find(x => x.id === input.id); const unit = s.units.find(u => u.id === input.unitId);
  if (!p || !unit || unit.buildingId !== p.buildingId) throw new Error('Pago y unidad deben pertenecer al mismo consorcio');
  if (p.status === 'posted') throw Object.assign(new Error('El pago ya está imputado'), { status: 409 });
  if (!inClosedPeriod(s, p)) throw new Error('El ajuste es solo para pagos de un período cerrado. Imputá este pago normalmente.');
  const reason = requiredReason(input.reason); const today = dateAR();
  markPosted(p, unit.id, actor); p.creditedAsAdjustment = true;
  s.ledger.push({ id: id('ledger'), unitId: unit.id, period: today.slice(0, 7), type: 'adjustment', amount: -p.amount, description: `Transferencia ${p.bankId} del ${p.date}, período cerrado · ${reason}`, date: today, paymentId: p.id, approvedBy: actor });
  audit(s, 'Pago acreditado como ajuste', `${p.bankId} → ${unit.id} · ${money(p.amount)} · ${reason}`, actor); return p;
}
export function reconcileExact(s, buildingId, actor) {
  financial(s, actor); let posted = 0, skipped = 0;
  for (const p of s.payments.filter(p => p.buildingId === buildingId && p.status === 'pending' && p.confidence === 'exact').sort((a,b) => a.date.localeCompare(b.date))) {
    // A late movement needs its own accounting review; it must not hold back the rest.
    if (inClosedPeriod(s, p)) { skipped++; continue; }
    postPayment(s, p.id, p.candidates[0], actor); posted++;
  }
  return { posted, skipped };
}
const isLiquidated = (s, buildingId, period) => s.periods.some(x => x.id === `${buildingId}:${period}`);
function expenseFields(s, input) {
  if (!s.buildings.some(b => b.id === input.buildingId) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.period)) throw new Error('Consorcio o período inválido');
  if (isLiquidated(s, input.buildingId, input.period)) throw new Error('El período ya está liquidado');
  const category = input.category || 'otros'; if (!isCategory(category)) throw new Error('Seleccioná un rubro válido');
  const amount = cents(input.amount); const description = String(input.description || '').trim().slice(0, 200);
  if (amount <= 0 || !description) throw new Error('Ingresá concepto e importe positivo');
  return { buildingId: input.buildingId, period: input.period, category, description, supplier: String(input.supplier || '').trim().slice(0, 100), receipt: String(input.receipt || '').trim().slice(0, 60), amount };
}
function openExpense(s, expenseId) {
  const e = s.expenses.find(x => x.id === expenseId); if (!e) throw Object.assign(new Error('Gasto inexistente'), { status: 404 });
  if (isLiquidated(s, e.buildingId, e.period)) throw Object.assign(new Error('El período ya está liquidado: el gasto forma parte de boletas emitidas'), { status: 409 });
  return e;
}
const expenseSummary = e => `${e.buildingId} · ${e.period} · ${EXPENSE_CATEGORIES[e.category] || EXPENSE_CATEGORIES.otros} · ${e.description}${e.supplier ? ` · ${e.supplier}` : ''}${e.receipt ? ` · ${e.receipt}` : ''} · ${money(e.amount)}`;
export function addExpense(s, input, actor) {
  financial(s, actor);
  const e = { id: id('exp'), ...expenseFields(s, input), createdAt: now() }; s.expenses.push(e); audit(s, 'Gasto registrado', expenseSummary(e), actor); return e;
}
export function updateExpense(s, expenseId, input, actor) {
  financial(s, actor); const e = openExpense(s, expenseId); const before = expenseSummary(e);
  const pick = name => input[name] === undefined ? e[name] : input[name];
  const fields = expenseFields(s, { ...Object.fromEntries(['buildingId', 'period', 'category', 'description', 'supplier', 'receipt'].map(name => [name, pick(name)])), amount: input.amount === undefined ? (e.amount / 100).toFixed(2) : input.amount });
  Object.assign(e, fields, { updatedAt: now() }); audit(s, 'Gasto corregido', `${before} → ${expenseSummary(e)}`, actor); return e;
}
export function deleteExpense(s, expenseId, actor) {
  financial(s, actor); const e = openExpense(s, expenseId);
  s.expenses = s.expenses.filter(x => x !== e); audit(s, 'Gasto eliminado', expenseSummary(e), actor); return { id: e.id };
}

export function previewLiquidation(s, input) {
  const building = s.buildings.find(b => b.id === input.buildingId); if (!building || !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.period)) throw new Error('Consorcio o período inválido');
  if (!validDate(input.due1) || !validDate(input.due2) || input.due1 >= input.due2) throw new Error('Los vencimientos deben ser fechas válidas y el segundo posterior al primero');
  if (input.due1 < dateAR()) throw new Error('El primer vencimiento de una nueva emisión no puede ser anterior a hoy');
  if (input.due1 <= input.period + '-28') throw new Error('Las expensas se emiten a mes vencido: revisá las fechas');
  const total = s.expenses.filter(x => x.buildingId === building.id && x.period === input.period).reduce((n, x) => n + x.amount, 0);
  if (total <= 0) throw new Error('Cargá los gastos del período antes de liquidar');
  if (s.payments.some(p => p.buildingId === building.id && p.status === 'pending' && p.date < input.due1)) throw new Error('Hay pagos pendientes de identificación. Revisalos antes de emitir deuda.');
  if (s.periods.some(p => p.buildingId === building.id && p.status === 'issued')) throw new Error('Cerrá el período anterior antes de generar la siguiente liquidación');
  const units = s.units.filter(u => u.buildingId === building.id);
  const shares = prorate(total, units);
  const rows = shares.map(share => {
    const u = units.find(u => u.id === share.unitId); const previous = balance(s, u.id);
    const gross = Math.max(0, share.amount + previous); const first = identifyAmount(gross, u.code);
    // A credit covering the charge stays as credit; don't create a fictitious amount payable.
    if (gross === 0) first.amount = first.adjustment = 0;
    const surchargeBase = Math.round(gross * building.surchargeBps / 10000);
    const second = gross === 0 ? { amount: 0, adjustment: 0 } : identifyAmount(first.amount + surchargeBase, u.code);
    return { unitId: u.id, shareBps: u.shareBps, currentCents: share.amount, previousBalanceCents: previous, identificationAdjustment: first.adjustment, totalCents: first.amount, secondCents: second.amount, surchargeCents: second.amount - first.amount };
  });
  return { buildingId: building.id, period: input.period, due1: input.due1, due2: input.due2, cutoff: input.due2, totalExpenses: total, identificationAdjustment: rows.reduce((n,r) => n + r.identificationAdjustment, 0), rows };
}
export function issueLiquidation(s, input, actor) {
  financial(s, actor); if (s.periods.some(p => p.id === `${input.buildingId}:${input.period}`)) throw Object.assign(new Error('Ese período ya fue emitido'), { status: 409 });
  const preview = previewLiquidation(s, input);
  const period = { ...preview, id: `${input.buildingId}:${input.period}`, status: 'issued', issuedAt: now(), approvedBy: actor }; delete period.rows; s.periods.push(period);
  for (const row of preview.rows) {
    const inv = { ...row, id: `FAC-${input.period.replace('-', '')}-${row.unitId}`, buildingId: input.buildingId, period: input.period, due1: input.due1, due2: input.due2, issuedAt: now(), testMark: s.settings.testInvoices !== false, portalToken: id('download') + id('token') };
    s.invoices.push(inv); s.ledger.push({ id: id('ledger'), unitId: row.unitId, period: input.period, type: 'charge', amount: row.currentCents + row.identificationAdjustment, description: `Expensas ${input.period} + ajuste identificador`, date: dateAR(), invoiceId: inv.id });
  }
  audit(s, 'Liquidación emitida', `${input.buildingId} · ${input.period} · ${money(preview.totalExpenses)} · ajuste ${money(preview.identificationAdjustment)}`, actor); return period;
}
export function closePeriod(s, periodId, actor, today = dateAR()) {
  financial(s, actor); const p = s.periods.find(p => p.id === periodId); if (!p) throw new Error('Período inexistente');
  if (p.status === 'closed') throw new Error('El período ya está cerrado');
  if (today <= p.cutoff) throw new Error('El cierre se habilita después del segundo vencimiento');
  if (s.payments.some(x => x.buildingId === p.buildingId && x.date <= p.cutoff && x.status === 'pending')) throw new Error('Hay pagos sin identificar anteriores al corte');
  assessSurcharges(s, p.buildingId, p.cutoff);
  p.status = 'closed'; p.closedAt = now(); p.closedBy = actor;
  p.balances = Object.fromEntries(s.units.filter(u => u.buildingId === p.buildingId).map(u => [u.id, balance(s, u.id, p.cutoff)]));
  audit(s, 'Período cerrado', `${p.id} · corte ${p.cutoff}`, actor); return p;
}

export const SLOT_OPTIONS = 12;
export function localSlots(s, from = new Date(), limit = SLOT_OPTIONS) {
  const dates = []; const today = dateAR(from);
  for (let d = 0; d < 10 && dates.length < limit; d++) {
    const day = new Date(today + 'T12:00:00Z'); day.setUTCDate(day.getUTCDate() + d);
    if ([0, 6].includes(day.getUTCDay())) continue;
    for (const hour of [9, 10, 11, 14, 15, 16]) {
      const start = `${day.toISOString().slice(0,10)}T${hour.toString().padStart(2,'0')}:00:00-03:00`; const end = new Date(new Date(start).getTime() + 30 * 60000).toISOString();
      if (new Date(start) <= from || s.appointments.some(a => a.status !== 'cancelled' && new Date(a.start) < new Date(end) && new Date(a.end) > new Date(start))) continue;
      dates.push({ start, end });
    }
  }
  return dates.slice(0, limit);
}
export function bookAppointment(s, input, actor = 'cliente') {
  const claim = s.claims.find(c => c.id === input.claimId); if (!claim) throw new Error('Reclamo inexistente');
  if (claim.priority === 'critica') throw new Error('El incidente crítico requiere intervención humana; no se agenda automáticamente');
  const existing = s.appointments.find(a => a.claimId === claim.id && a.status !== 'cancelled'); if (existing) throw new Error('El reclamo ya tiene una cita');
  const slot = localSlots(s, new Date(), Infinity).find(x => x.start === input.start); if (!slot) throw new Error('El horario ya no está disponible');
  const a = { id: id('cita'), claimId: claim.id, unitId: claim.unitId, ...slot, status: 'reserved_local', createdAt: now() }; s.appointments.push(a);
  queue(s, 'calendar', { appointmentId: a.id }, `calendar:${a.id}`); audit(s, 'Cita reservada en agenda local', `${claim.id} · ${a.start}`, actor); return a;
}
