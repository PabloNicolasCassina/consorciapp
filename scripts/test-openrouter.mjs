import assert from 'node:assert/strict';
import { openStore } from '../src/store.mjs';
import { reply, identityFor } from '../src/assistant.mjs';
import { aiConfig } from '../src/ai-config.mjs';
import { balance as registeredBalance } from '../src/domain.mjs';
import { money } from '../src/money.mjs';

if (!process.argv.includes('--live')) {
  console.error('Prueba con consumo real: node scripts/test-openrouter.mjs --live');
  process.exit(1);
}
process.loadEnvFile('.env');
assert.equal(aiConfig().aiProvider, 'openrouter');
assert.ok(aiConfig().aiConfigured, 'Falta configurar OPENROUTER_API_KEY');
const store = openStore(':memory:');
const originalFetch = globalThis.fetch;
const generations = [];
const tools = new Set();
globalThis.fetch = async (url, options) => {
  assert.equal(new URL(String(url)).origin, 'https://openrouter.ai');
  const body = JSON.parse(options.body);
  for (const message of body.messages || []) if (message.role === 'tool') tools.add(message.tool_call_id);
  const response = await originalFetch(url, options);
  const data = await response.clone().json().catch(() => ({}));
  if (!response.ok) throw new Error(`OpenRouter HTTP ${response.status} · código ${Number(data.error?.code) || response.status}`);
  generations.push({ provider: data.provider, model: data.model, inputTokens: data.usage?.prompt_tokens, outputTokens: data.usage?.completion_tokens, costUSD: data.usage?.cost });
  console.log(`Respuesta ${generations.length} recibida · proveedor ${data.provider || 'sin informar'} · tokens ${data.usage?.total_tokens ?? 'sin informar'}`);
  return response;
};
try {
  const identity = identityFor(store.read(), '5493510000001');
  const balance = await reply(store, identity, 'Consultá mi cuenta corriente y decime el saldo registrado y sus movimientos.');
  assert.equal(balance.mode, 'openrouter');
  assert.ok(tools.size > 0, 'El modelo no consultó la herramienta de cuenta');
  const normalize = text => text.replace(/\s/g, '');
  assert.ok(normalize(balance.text).includes(normalize(money(registeredBalance(store.read(), identity.unitId)))), 'La respuesta no conserva el saldo en pesos');
  if (process.argv.includes('--balance-only')) {
    console.log(JSON.stringify({ ok: true, saldo: balance.text, generations, totalCostUSD: generations.reduce((sum, g) => sum + (g.costUSD || 0), 0) }, null, 2));
  } else {
  const before = store.read().claims.length;
  const claim = await reply(store, identity, 'Registrá un reclamo nuevo: se rompió la cerradura del portón del edificio y no cierra desde esta mañana.');
  assert.equal(store.read().claims.length, before + 1, 'El reclamo no se registró');
  console.log(JSON.stringify({ ok: true, config: aiConfig(), saldo: balance.text, reclamo: claim.text, generations, totalCostUSD: generations.reduce((sum, g) => sum + (g.costUSD || 0), 0), externalDeliveries: 0 }, null, 2));
  }
} catch (error) {
  // Provider SDK errors may carry request headers. Never serialize those errors.
  console.error(error.name === 'AssertionError' ? error.message : /^OpenRouter HTTP \d+ · código \d+$/.test(error.message) ? error.message : `Prueba no completada (${error.name || 'Error'}). Sin publicar detalles del proveedor.`);
  process.exitCode = 1;
} finally {
  globalThis.fetch = originalFetch;
  store.close();
}
