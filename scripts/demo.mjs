import { createServer } from 'node:net';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { PORTAL_ACCESS, presentationEnv, preparePresentation } from '../src/presentation.mjs';

const known=['--continuar','--sin-ia'];const args=process.argv.slice(2);const unknown=args.find(x=>!known.includes(x));
if(unknown){console.error(`Opción desconocida: ${unknown}. Disponibles: ${known.join(' ')}`);process.exit(2);}
// The path is fixed on purpose: this command replaces the file on every start.
const path=fileURLToPath(new URL('../data/presentacion.sqlite',import.meta.url));
const port=Number(process.env.PRESENTATION_PORT || 3211);
// Checked before touching the data, so a presentation already running keeps its database.
const probe=createServer();probe.listen(port,'127.0.0.1');
try{await once(probe,'listening');}catch{console.error(`El puerto ${port} está ocupado. Si ya hay una presentación abierta, usá http://localhost:${port} o cerrala con Ctrl+C.`);process.exit(1);}
probe.close();await once(probe,'close');
const fresh=preparePresentation(path,{keep:args.includes('--continuar')});
Object.assign(process.env,presentationEnv({path,port,ai:!args.includes('--sin-ia')}));
console.log(fresh?'Presentación: datos ficticios nuevos, con fechas relativas a hoy.':'Presentación: se conservan los datos de la última vez.');
console.log('Trello, WhatsApp, Gmail y Calendar están apagados. Tu base habitual no se usa.');
console.log(`Portal del vecino: http://localhost:${port}/portal · unidad ${PORTAL_ACCESS.unitId} · PIN ${PORTAL_ACCESS.pin}`);
await import('../src/server.mjs');
