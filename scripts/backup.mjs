import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../src/store.mjs';
import { checkBackup, createBackup, listBackups, restoreBackup } from '../src/backup.mjs';

const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const fail=message=>{console.error(message);process.exit(1);};
const usage='Uso: npm run respaldo [-- --lista | --restaurar archivo.sqlite [--yes]] [--db ruta.sqlite]';
if(existsSync(resolve(root,'.env')))process.loadEnvFile(resolve(root,'.env'));
const args=process.argv.slice(2);const flag=name=>{const at=args.indexOf(name);if(at<0)return false;args.splice(at,1);return true;};
const option=name=>{const at=args.indexOf(name);if(at<0)return null;const [,value]=args.splice(at,2);if(!value || value.startsWith('--'))fail(usage);return resolve(value);};
const path=option('--db') || resolve(process.env.DATABASE_PATH || resolve(root,'data/consorcio.sqlite'));
const from=option('--restaurar');const list=flag('--lista');const confirmed=flag('--yes');
if(args.length || (list && from))fail(usage);
try{
  if(from){
    const {units}=checkBackup(from);console.log(`Respaldo válido: ${from} · ${units} unidades\nDestino: ${path}`);
    if(!confirmed){console.log('No se cambió nada. Detené la aplicación y volvé a ejecutar con --yes para restaurar.');process.exit(2);}
    const {previous}=restoreBackup(from,path);if(previous)console.log(`Base anterior guardada en ${previous}`);console.log('Restaurado. Todos tienen que volver a ingresar y los envíos pendientes quedaron para revisar.');
  }else{
    if(!existsSync(path))fail(`No existe la base ${path}`);
    if(!list){const store=openStore(path);try{console.log(`Respaldo creado: ${createBackup(store,path,{prefix:'manual'})}`);}finally{store.close();}}
    else{const all=listBackups(path,['auto','manual','pre-restore']);for(const x of all)console.log(`${x.at} · ${x.path}`);if(!all.length)console.log('Todavía no hay respaldos.');}
  }
}catch(e){fail(e.message);}
