import test from 'node:test';
import assert from 'node:assert/strict';
import { generateText, tool } from 'ai';
import { z } from 'zod';
import { aiConfig, createAIModel } from '../src/ai-config.mjs';
import { openStore } from '../src/store.mjs';
import { toolsFor, identityFor } from '../src/assistant.mjs';
import { renderAccountForAssistant } from '../src/ai-account.mjs';

test('la herramienta de cuenta expresa pesos con decimales, sin exponer centavos ni tokens de descarga', async () => {
  const store = openStore(':memory:');
  try {
    const identity = identityFor(store.read(), '5493510000001');
    const result = await toolsFor(store, identity).consultar_cuenta.execute({ unitId: '3001' }, {});
    assert.equal(result.balance.replace(/\s/g, ''), '$100.000,01');
    assert.equal(result.entries[0].amount.replace(/\s/g, ''), '$100.000,01');
    assert.equal(result.invoices[0].total.replace(/\s/g, ''), '$100.000,01');
    assert.ok(!JSON.stringify(result).includes('portalToken'));
    assert.ok(!JSON.stringify(result).includes('10000001'));
    const text = renderAccountForAssistant(result);
    assert.ok(text.includes(store.read().invoices[0].id));
    assert.ok(text.replace(/\s/g, '').includes('$100.000,01'));
  } finally { store.close(); }
});

test('OpenRouter transmite herramientas y restringe la ruta sin exponer credenciales en el estado', async () => {
  const env = { AI_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'test-only-key' };
  const status = aiConfig(env);
  assert.equal(status.aiConfigured, true);
  assert.ok(!JSON.stringify(status).includes(env.OPENROUTER_API_KEY));
  let calls = 0;
  const model = createAIModel(env, async (url, options) => {
    calls++;
    assert.equal(String(url), 'https://openrouter.ai/api/v1/chat/completions');
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'deepseek/deepseek-v4.1-flash');
    assert.deepEqual(body.provider, { only: ['open-inference/fp4'], allow_fallbacks: false, require_parameters: true });
    assert.equal(body.reasoning.enabled, false);
    assert.equal(body.tools[0].function.name, 'consultar_cuenta');
    return new Response(JSON.stringify({ id: 'fake-generation', model: body.model, created: 1, choices: [{ index: 0, message: { role: 'assistant', content: 'Respuesta de prueba' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } }), { headers: { 'Content-Type': 'application/json' } });
  });
  const result = await generateText({ model, prompt: 'Consultar saldo', tools: { consultar_cuenta: tool({ inputSchema: z.object({ unitId: z.string() }) }) }, maxRetries: 0 });
  assert.equal(result.text, 'Respuesta de prueba');
  assert.equal(calls, 1);
  assert.equal(aiConfig({ ...env, AI_PROVIDER: 'demo' }).aiConfigured, false);
});
