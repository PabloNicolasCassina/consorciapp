export function deliveryMode(type, env = process.env) {
  const mode = type === 'trello' ? env.TRELLO_MODE || env.INTEGRATIONS_MODE : env.INTEGRATIONS_MODE;
  return mode === 'live' ? 'live' : 'demo';
}

export function automaticDelivery(type, env = process.env) {
  return env.AUTO_DISPATCH === 'true' || (type === 'trello' && env.TRELLO_AUTO_DISPATCH === 'true');
}

export function trelloSyncNote(state, claimId, env = process.env) {
  const claim = state.claims.find(c => c.id === claimId);
  const items = state.outbox.filter(o => o.type === 'trello' && o.payload.claimId === claimId);
  if (items.some(o => ['uncertain', 'blocked'].includes(o.status))) return 'La sincronización con Trello requiere revisión de la oficina.';
  if (claim?.trelloId && items.length && items.every(o => ['sent', 'simulated'].includes(o.status))) return 'Trello confirmó la tarjeta del reclamo.';
  if (deliveryMode('trello', env) !== 'live') return 'Trello está en modo de prueba; no se creó una tarjeta externa.';
  return automaticDelivery('trello', env) ? 'El envío a Trello se procesará automáticamente en los próximos segundos.' : 'El envío a Trello está pendiente de ejecución por la oficina.';
}
