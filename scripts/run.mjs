import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
const bundled=`${homedir()}/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node`;
const binary=Number(process.versions.node.split('.')[0])>=24?process.execPath:process.env.CONSORCIO_NODE || (existsSync(bundled)?bundled:null);
if(!binary){console.error('Instalá Node.js 24 o superior para ejecutar Consorcio.');process.exit(1);}
const [mode,...args]=process.argv.slice(2);
const commands={dev:['src/server.mjs'],demo:['scripts/demo.mjs'],access:['scripts/access.mjs'],backup:['scripts/backup.mjs'],office:['scripts/office.mjs'],test:['--test','tests/*.test.mjs'],check:['scripts/check.mjs'],verify:['scripts/verify.mjs'],agent:['node_modules/eve/bin/eve.js','dev'],build:['node_modules/eve/bin/eve.js','build'],typecheck:['node_modules/typescript/bin/tsc']};
const child=spawn(binary,[...(commands[mode] || [mode]),...args],{stdio:'inherit',env:{...process.env,EVE_TELEMETRY_DISABLED:'1'}});
// A child killed by a signal reports a null code; that is not a success.
child.on('exit',code=>process.exit(code ?? 1));for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>child.kill(signal));
