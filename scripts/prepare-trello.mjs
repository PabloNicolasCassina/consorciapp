import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { claimLists, priorityLabels, trelloRequest } from '../src/trello.mjs';

process.loadEnvFile('.env');
const boardId = process.argv[2];
if (!/^[a-f0-9]{24}$/.test(boardId || '')) {
  console.error('Uso: node scripts/prepare-trello.mjs ID_TABLERO [--apply]');
  process.exit(1);
}
try {
  const board = await trelloRequest(`/boards/${boardId}?fields=name,desc,url,closed&lists=open&list_fields=name,pos&labels=all&label_fields=name,color`);
  if (board.closed) throw new Error('El tablero está archivado');
  console.log(`Tablero: ${board.name}. Etapas: ${claimLists.map(x => x.name).join(' → ')}.`);
  if (!process.argv.includes('--apply')) process.exit(0);
  const lists = {};
  for (const [index, stage] of claimLists.entries()) {
    const existing = board.lists.find(x => x.name === stage.name) || board.lists.find(x => x.name === stage.previous);
    const result = await trelloRequest(existing ? `/lists/${existing.id}` : '/lists', {
      method: existing ? 'PUT' : 'POST',
      body: { name: stage.name, pos: String((index + 1) * 16384), ...(!existing ? { idBoard: boardId } : {}) },
    });
    lists[stage.status] = result.id;
    console.log(`Lista preparada: ${stage.name}`);
  }
  const labels = {};
  for (const spec of priorityLabels) {
    const existing = board.labels.find(x => x.name === spec.name) || board.labels.find(x => !x.name && x.color === spec.color);
    const result = await trelloRequest(existing ? `/labels/${existing.id}` : `/boards/${boardId}/labels`, {
      method: existing ? 'PUT' : 'POST', body: { name: spec.name, color: spec.color },
    });
    labels[spec.priority] = result.id;
    console.log(`Etiqueta preparada: ${spec.name}`);
  }
  const marker = '\n\n## Gestión de reclamos · Consorcio\n';
  const guide = `Una tarjeta por reclamo, con código REC, consorcio, unidad, canal, responsable, prioridad y relato.\n\nEtapas:\n- Nuevos: recibido, pendiente de gestión.\n- Espera autorización: administración debe decidir si se contacta al proveedor. No autoriza gastos ni trabajos.\n- En atención: la oficina está gestionando la solución.\n- Espera al cliente: falta información o una respuesta del vecino.\n- Resueltos: se confirmó que el problema terminó.\n\nLas etiquetas indican prioridad normal, alta o crítica. Los incidentes críticos requieren intervención humana inmediata.\n\nLa app es la fuente del estado: los cambios se sincronizan de app a Trello cuando se ejecuta el envío. Mover una tarjeta en Trello todavía no actualiza la app. La entrega al grupo de empleados es manual. No registrar comprobantes, saldos ni credenciales en este tablero.\n\nConfiguración inicial: envíos de la app simulados; activación real pendiente.`;
  await trelloRequest(`/boards/${boardId}`, { method: 'PUT', body: { desc: (board.desc || '').split(marker)[0] + marker + guide } });
  const values = { TRELLO_BOARD_ID: boardId, TRELLO_LIST_ID: lists.nuevo, TRELLO_LIST_IDS: JSON.stringify(lists), TRELLO_PRIORITY_LABEL_IDS: JSON.stringify(labels) };
  let local = readFileSync('.env', 'utf8');
  for (const [name, value] of Object.entries(values)) {
    const pattern = new RegExp(`^${name}=.*$`, 'm');
    local = pattern.test(local) ? local.replace(pattern, () => `${name}=${value}`) : local.trimEnd() + `\n${name}=${value}\n`;
  }
  writeFileSync('.env', local); chmodSync('.env', 0o600);
  const confirmed = await trelloRequest(`/boards/${boardId}/lists?fields=name&filter=open`);
  if (claimLists.some(stage => !confirmed.some(list => list.id === lists[stage.status] && list.name === stage.name))) throw new Error('No se pudo verificar la estructura final');
  console.log(JSON.stringify({ board: board.name, url: board.url, lists: confirmed.map(x => ({ id: x.id, name: x.name })), labels, configurationSaved: true, integrationMode: process.env.INTEGRATIONS_MODE }));
} catch (error) {
  console.error(/^Trello rechazó|^El tablero|^No se pudo/.test(error.message) ? error.message : `No se completó la preparación (${error.name}). Credenciales omitidas.`);
  process.exitCode = 1;
}
