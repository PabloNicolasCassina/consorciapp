import assert from 'node:assert/strict';
import { openStore, now } from '../src/store.mjs';
import { reply, identityFor } from '../src/assistant.mjs';

if (!process.argv.includes('--live')) {
  console.error('Prueba con consumo real: node scripts/test-complaints.mjs --live');
  process.exit(1);
}
process.loadEnvFile('.env');
const store = openStore(':memory:');
try {
  // Reproduce a complaint following a balance query, with the UI's default
  // building different from the selected customer's building.
  const identity = identityFor(store.read(), '5493510000102');
  store.mutate(s => s.sessions.push({ id: 'regression', key: `whatsapp:${identity.sender}`, messages: [
    { role: 'user', text: 'Quiero ver mi saldo', at: now() },
    { role: 'assistant', text: 'Cuenta de la unidad 4002 · Torre Norte. Saldo registrado: $ 0,00.', at: now() },
  ] }));
  let before = store.read().claims.length;
  const result = await reply(store, identity, 'Hay una inundación en el baño de mi departamento');
  assert.equal(store.read().claims.length, before + 1, 'No se creó en el primer mensaje');
  const claim = store.read().claims[0];
  assert.equal(claim.unitId, '4002');
  assert.equal(claim.status, 'pendiente_autorizacion');
  assert.equal(result.claims[0].id, claim.id);
  assert.ok(result.text.includes(claim.id));
  console.log('Primer mensaje después de consulta de saldo: reclamo creado en 4002, con identificador real y solicitud pendiente.');
  before = store.read().claims.length;
  const followup = await reply(store, identity, 'Viene del departamento 4C de arriba y sigue entrando agua en el baño. Agregalo a este reclamo.');
  assert.equal(store.read().claims.length, before, 'La ampliación duplicó el reclamo');
  assert.equal(store.read().claims.find(c => c.id === claim.id).messages.length, 2);
  assert.equal(followup.claims[0].id, claim.id);
  console.log('Segundo mensaje: amplía el mismo reclamo, sin duplicados.');
  const other = identityFor(store.read(), '5493510000001');
  before = store.read().claims.length;
  const first = await reply(store, other, 'Hay una inundación en el baño de mi departamento');
  assert.equal(store.read().claims.length, before + 1, 'No se creó el reclamo para 3001');
  assert.equal(first.claims[0].unitId, '3001');
  console.log('Unidad 3001: reclamo creado sin volver a pedir identidad ni unidad. Sin envíos externos y sin tocar la base del panel.');
} catch (error) {
  console.error(error.name === 'AssertionError' ? error.message : `Prueba no completada (${error.name || 'Error'}). Detalles del proveedor omitidos.`);
  process.exitCode = 1;
} finally { store.close(); }
