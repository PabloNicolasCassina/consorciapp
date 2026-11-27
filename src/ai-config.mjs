import { createGoogle } from '@ai-sdk/google';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';

// Called at request time because the server loads .env after importing modules.
// This public status deliberately contains no credentials.
export function aiConfig(env = process.env) {
  const provider = env.AI_PROVIDER || (env.OPENROUTER_API_KEY ? 'openrouter' : 'gemini');
  if (!['openrouter', 'gemini', 'demo'].includes(provider)) throw new Error('AI_PROVIDER debe ser openrouter, gemini o demo');
  return {
    aiProvider: provider,
    aiConfigured: provider === 'openrouter' ? !!env.OPENROUTER_API_KEY : provider === 'gemini' && !!env.GEMINI_API_KEY,
    aiLabel: provider === 'openrouter' ? 'OpenRouter' : provider === 'gemini' ? 'Gemini' : 'Prueba sin IA',
    model: provider === 'openrouter' ? env.OPENROUTER_MODEL || 'deepseek/deepseek-v4.1-flash' : env.GEMINI_MODEL || 'gemini-3.8-flash',
    endpoint: provider === 'openrouter' ? env.OPENROUTER_PROVIDER || 'open-inference/fp4' : null,
  };
}

export function createAIModel(env = process.env, fetchImplementation = globalThis.fetch) {
  const config = aiConfig(env);
  if (config.aiProvider === 'openrouter') {
    return createOpenRouter({
      apiKey: env.OPENROUTER_API_KEY,
      compatibility: 'strict',
      appName: 'Consorcio · pruebas locales',
      fetch: fetchImplementation,
      extraBody: {
        provider: { only: [config.endpoint], allow_fallbacks: false, require_parameters: true },
        reasoning: { enabled: false },
      },
    }).chat(config.model);
  }
  if (config.aiProvider === 'gemini') return createGoogle({ apiKey: env.GEMINI_API_KEY })(config.model);
  throw new Error('El modo demo no usa un modelo de IA');
}
