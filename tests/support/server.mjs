import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const ADMIN = 'portal-test-token';

async function freePort() {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

export async function withServer(run, env = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'consorcio-portal-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['src/server.mjs'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), DATABASE_PATH: join(folder, 'portal.db'), APP_ADMIN_TOKEN: ADMIN, AI_PROVIDER: 'demo', INTEGRATIONS_MODE: 'demo', TRELLO_MODE: 'demo', AUTO_DISPATCH: 'false', GEMINI_API_KEY: '', OPENROUTER_API_KEY: '', TRELLO_KEY: '', TRELLO_TOKEN: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = ''; child.stderr.on('data', data => stderr += data);
  try {
    await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw new Error(stderr || 'el servidor no inició'); })]);
    const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
      const res = await fetch(base + path, { method, headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
      return { status: res.status, json, text, setCookie: res.headers.getSetCookie ? res.headers.getSetCookie() : [] };
    };
    await run({ call, base, dbPath: join(folder, 'portal.db') });
  } finally {
    child.kill('SIGTERM');
    await once(child, 'exit').catch(() => {});
    rmSync(folder, { recursive: true, force: true });
  }
}
