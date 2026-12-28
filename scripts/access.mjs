import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, audit } from '../src/store.mjs';

// Way back in when no administrator can sign in. It needs access to this computer.
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const fail=message=>{console.error(message);process.exit(1);};
if(existsSync(resolve(root,'.env')))process.loadEnvFile(resolve(root,'.env'));
const args=process.argv.slice(2);let path=process.env.DATABASE_PATH || resolve(root,'data/consorcio.sqlite');
const at=args.indexOf('--db');if(at>=0){if(!args[at+1])fail('--db necesita una ruta de base');path=resolve(args[at+1]);args.splice(at,2);}
if(args.length>1 || args[0]?.startsWith('-'))fail('Uso: npm run acceso -- [id de la persona] [--db ruta.sqlite]');
if(!existsSync(path))fail(`No existe la base ${path}`);
const store=openStore(path);
try{
  const staff=store.read().staff;const accounts=store.staffAuth.summary();
  if(!args.length){
    for(const x of staff)console.log(`${x.id} · ${x.name} · ${x.role} · ${!x.active?'dada de baja':accounts[x.id]?`usuario ${accounts[x.id].username}`:'sin cuenta'}`);
    console.log('Para generar un código: npm run acceso -- <id>');
  }else{
    const person=staff.find(x=>x.id===args[0]);const {code,hours}=store.staffAuth.invite(person);
    store.mutate(s=>audit(s,'Código de acceso a la oficina generado',`${person.name} · desde la computadora del servidor`));
    console.log(`Código para ${person.name}: ${code}`);
    console.log(`Vale ${hours} horas y sirve una sola vez. En la pantalla de ingreso: “Tengo un código”.`);
  }
}catch(e){console.error(e.message);process.exitCode=1;}finally{store.close();}
