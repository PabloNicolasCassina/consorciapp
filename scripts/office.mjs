import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOffice, DATABASE_EXISTS } from '../src/office.mjs';

const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const usage='Uso: npm run oficina -- --nombre "Nombre y apellido" --whatsapp 5493511234567 [--reemplazar] [--db ruta.sqlite]';
const fail=message=>{console.error(message);process.exit(1);};
if(existsSync(resolve(root,'.env')))process.loadEnvFile(resolve(root,'.env'));
const args=process.argv.slice(2);
const option=name=>{const at=args.indexOf(name);if(at<0)return null;const [,value]=args.splice(at,2);if(!value || value.startsWith('--'))fail(usage);return value;};
const name=option('--nombre'),phone=option('--whatsapp'),db=option('--db');
const at=args.indexOf('--reemplazar');if(at>=0)args.splice(at,1);
if(args.length || !name || !phone)fail(usage);
try{
  const {previous,code,hours}=createOffice(resolve(db || process.env.DATABASE_PATH || resolve(root,'data/consorcio.sqlite')),{name,phone,replace:at>=0});
  if(previous)console.log(`Base anterior guardada en ${previous}`);
  console.log(`Oficina vacía creada.\nCódigo para ${name.trim()}: ${code}`);
  console.log(`Vale ${hours} horas y sirve una sola vez. Abrí la aplicación y, en la pantalla de ingreso, elegí “Tengo un código”.`);
}catch(e){fail(e.code===DATABASE_EXISTS?`${e.message}\nPara empezar de cero, detené la aplicación y agregá --reemplazar: la base actual se guarda aparte.`:e.message);}
