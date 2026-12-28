import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { openStore, audit, backupEnvelope } from './store.mjs';
import * as domain from './domain.mjs';
import { reply, identityFor } from './assistant.mjs';
import { integrationStatus, dispatch, processOutbox, pollGmail, pollStatements, validSignature, ingestWhatsapp, processWhatsapp, availableSlots } from './integrations.mjs';
import { dayMonthYear, invoicePDF, isTestInvoice } from './pdf.mjs';
import { EXPENSE_CATEGORIES } from './expenses.mjs';
import { SPECIALTIES } from './providers.mjs';
import { portalState, portalClaim, portalNotice } from './portal.mjs';
import { checkPin, SESSION_HOURS } from './auth.mjs';
import { STAFF_SESSION_HOURS } from './staff-auth.mjs';
import { createAttempts, originOf } from './attempts.mjs';
import { createSchedule } from './backup.mjs';
import { money, cents, dateAR, integer } from './money.mjs';
import { id } from './store.mjs';

const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
if(existsSync(resolve(root,'.env'))) process.loadEnvFile(resolve(root,'.env'));
const databasePath=process.env.DATABASE_PATH || resolve(root,'data/consorcio.sqlite');const store=openStore(databasePath);
const backups=process.env.AUTO_BACKUP==='false'?null:createSchedule(store,databasePath);
const attempts=createAttempts();
// Every sign-in goes through here: a blocked origin is refused before any password work.
function signIn(req,work,resent){const origin=originOf(req);attempts.check(origin);try{return work();}catch(e){attempts.fail(origin,resent);throw e;}}
// A process killed during a request cannot safely infer whether the provider accepted it.
store.mutate(s=>{for(const o of s.outbox)if(o.status==='sending'){o.status='uncertain';o.error='El proceso se reinició durante el envío. Verificá el servicio antes de reintentar.';}for(const i of s.inbox)if(i.channel==='whatsapp' && i.status==='processing'){i.status='failed';i.error='El servidor se reinició durante el procesamiento. Revisá el registro antes de reintentar.';}});
const port=Number(process.env.PORT || 3210);
const safeEqual=(a,b)=>{const x=Buffer.from(a || ''),y=Buffer.from(b || '');return x.length===y.length && timingSafeEqual(x,y);};
function send(res,status,body,type='application/json') {
  res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"});res.end(type==='application/json'?JSON.stringify(body):body);
}
async function rawBody(req){let body=Buffer.alloc(0);for await(const part of req){body=Buffer.concat([body,part]);if(body.length>2_100_000)throw new Error('Solicitud demasiado grande');}return body;}
// Only our own proxy can reach the server: it listens on loopback, or on the private
// network of compose.yaml. That is why these headers can be trusted.
const secureFlag=req=>req.socket.encrypted || req.headers['x-forwarded-proto']==='https'?'; Secure':'';
const residentCookieHeader=(req,token,maxAge=SESSION_HOURS*3600)=>`consorcio_vecino=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secureFlag(req)}`;
const staffCookieHeader=(req,token,maxAge=STAFF_SESSION_HOURS*3600)=>`consorcio_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secureFlag(req)}`;
// A malformed cookie counts as no cookie.
const readCookie=(req,name)=>{const value=req.headers.cookie?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1];try{return value?decodeURIComponent(value):'';}catch{return '';}};
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://localhost');const path=url.pathname;
    const requestHost=(req.headers.host || '').split(':')[0];
    // A proxy always adds this header, so a forged Host cannot pass for this computer.
    const localHost=!req.headers['x-forwarded-for'] && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && ['localhost','127.0.0.1','[::1]'].includes(requestHost);
    const publicWebhook=path==='/webhooks/whatsapp';
    // The resident portal authenticates with its own cookie, never with APP_ADMIN_TOKEN.
    const resident=path==='/portal'||path==='/portal.js'||path==='/portal.css'||path==='/api/portal'||(path.startsWith('/api/portal/') && path!=='/api/portal/revoke');
    const invoiceLink=path.startsWith('/boletas/');
    // With the first office account the shared key stops working and every action
    // belongs to whoever signed in. Without accounts the panel is a local prototype:
    // from outside it only accepts a one-time code, unless there is a shared key.
    const accounts=store.staffAuth.enabled() || (!localHost && !process.env.APP_ADMIN_TOKEN);
    if(req.headers.origin && req.headers.origin!==`http://${req.headers.host}` && req.headers.origin!==`https://${req.headers.host}`)return send(res,403,{error:'Origen no autorizado'});
    if(publicWebhook){
      if(req.method==='GET'){
        if(process.env.WHATSAPP_VERIFY_TOKEN && url.searchParams.get('hub.mode')==='subscribe' && safeEqual(url.searchParams.get('hub.verify_token'),process.env.WHATSAPP_VERIFY_TOKEN))return send(res,200,url.searchParams.get('hub.challenge'),'text/plain');
        return send(res,403,{error:'Verificación inválida'});
      }
      if(req.method!=='POST')return send(res,405,{error:'Método inválido'});
      const raw=await rawBody(req);if(!validSignature(raw,req.headers['x-hub-signature-256'],process.env.WHATSAPP_APP_SECRET))return send(res,403,{error:'Firma inválida'});
      const payload=JSON.parse(raw.toString());
      // Commit to SQLite before acknowledging. A durable inbox worker calls the model later.
      ingestWhatsapp(store,payload);return send(res,200,{received:true});
    }
    if(invoiceLink){
      const token=path.split('/')[2]?.replace(/\.pdf$/,'');const inv=store.read().invoices.find(x=>safeEqual(x.portalToken,token));
      if(!inv)return send(res,404,'Boleta no encontrada','text/plain');
      if(path.endsWith('.pdf'))return send(res,200,await invoicePDF(store.read(),inv.id),'application/pdf');
      return send(res,200,`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"><title>Boleta de expensas</title><main class="portal"><div class="brand-mark">C</div><p class="eyebrow">${isTestInvoice(inv)?'PORTAL DE PRUEBA':'BOLETA DE EXPENSAS'}</p><h1>Expensas ${escape(inv.period)}</h1><p>Unidad ${escape(inv.unitId)}</p><h2>${escape(money(inv.totalCents))}</h2><p>Primer vencimiento: ${escape(dayMonthYear(inv.due1))}</p><a class="button primary" href="/boletas/${escape(token)}.pdf">Descargar boleta PDF</a><p class="muted">Documento emitido. Los pagos posteriores se consultan en cuenta corriente.</p></main></html>`,'text/html; charset=utf-8');
    }
    const adminToken=process.env.APP_ADMIN_TOKEN;
    const officeToken=readCookie(req,'consorcio_session');
    if(path==='/api/login' && req.method==='POST'){
      const input=JSON.parse((await rawBody(req)).toString()) || {};
      if(accounts){
        let session;try{session=signIn(req,()=>store.staffAuth.login(store.read().staff,input));}catch(e){if(e.status)throw e;return send(res,401,{error:e.message,login:'accounts'});}
        store.mutate(s=>audit(s,'Ingreso a la oficina','Usuario y contraseña',session.staffId));
        res.setHeader('Set-Cookie',staffCookieHeader(req,session.token));return send(res,200,{ok:true});
      }
      try{signIn(req,()=>{if(!adminToken || !safeEqual(input.token,adminToken))throw new Error('Clave inválida');});}catch(e){if(e.status)throw e;return send(res,401,{error:e.message});}
      res.setHeader('Set-Cookie',staffCookieHeader(req,adminToken,28800));return send(res,200,{ok:true});
    }
    // The one-time code is the credential here, so this route works without a session.
    if(path==='/api/access/redeem' && req.method==='POST'){
      const input=JSON.parse((await rawBody(req)).toString()) || {};const session=signIn(req,()=>store.staffAuth.redeem(store.read().staff,input));
      store.mutate(s=>audit(s,'Cuenta de la oficina configurada','Código de un solo uso',session.staffId));
      res.setHeader('Set-Cookie',staffCookieHeader(req,session.token));return send(res,200,{ok:true});
    }
    if(path==='/api/logout' && req.method==='POST'){
      if(officeToken)store.staffAuth.closeSession(officeToken);
      res.setHeader('Set-Cookie',staffCookieHeader(req,'',0));return send(res,200,{ok:true});
    }
    const office=accounts && path.startsWith('/api/') && !resident?store.staffAuth.sessionFrom(officeToken,store.read().staff):null;
    if(path.startsWith('/api/') && !resident){
      if(accounts){if(!office)return send(res,401,{error:'Ingresá con tu usuario y contraseña',login:'accounts'});}
      else if(adminToken){
        const denied={error:'Ingresá la clave de administración',login:'token'};const offered=[req.headers.authorization?.replace(/^Bearer /,''),officeToken].filter(Boolean);
        if(!offered.length)return send(res,401,denied);
        try{signIn(req,()=>{if(!offered.some(x=>safeEqual(x,adminToken)))throw new Error('Clave inválida');},offered.join('\n'));}
        catch(e){if(e.status)throw e;if(officeToken)res.setHeader('Set-Cookie',staffCookieHeader(req,'',0));return send(res,401,denied);}
      }
    }
    const residentToken=readCookie(req,'consorcio_vecino');
    const residentSession=residentToken?store.auth.sessionFrom(residentToken):null;
    // The browser drops the cookie on its own Max-Age, so a renewed session must renew it too.
    if(residentSession?.renewed)res.setHeader('Set-Cookie',residentCookieHeader(req,residentToken));
    if(req.method==='GET' && path==='/api/portal'){
      if(!residentSession)return send(res,401,{error:'Ingresá con el código de tu unidad'});
      return send(res,200,portalState(store.read(),residentSession.unitId));
    }
    if(req.method==='GET' && path==='/api/state'){
      const s=store.read();const staffAccess=!office || s.staff.find(x=>x.id===office.staffId).role==='admin'?store.staffAuth.summary():{};
      return send(res,200,{...s,session:{mode:accounts?'accounts':'shared',staffId:office?.staffId??null},backups:backups?.status()??null,staffAccess,units:s.units.map(u=>({...u,balance:domain.balance(s,u.id)})),payments:s.payments.map(p=>({...p,inClosedPeriod:domain.inClosedPeriod(s,p)})),claims:s.claims.map(c=>({...c,suggested:domain.suggestProvider(s,c)})),specialties:SPECIALTIES,expenseCategories:EXPENSE_CATEGORIES,portalAccess:store.auth.accessSummary(),integrations:integrationStatus(),localOnly:true});
    }
    if(req.method==='GET' && path==='/api/slots')return send(res,200,await availableSlots(store));
    if(req.method==='GET' && path==='/api/backup'){res.setHeader('Content-Disposition','attachment; filename="consorcio-backup.json"');return send(res,200,backupEnvelope(store.read()));}
    const pdfMatch=/^\/api\/invoices\/([^/]+)\.pdf$/.exec(path);
    if(req.method==='GET' && pdfMatch)return send(res,200,await invoicePDF(store.read(),pdfMatch[1]),'application/pdf');
    if(path.startsWith('/api/') && ['POST','PATCH'].includes(req.method)){
      const input=JSON.parse((await rawBody(req)).toString() || '{}');
      // With accounts, who acts comes from the session: a declared actor is ignored.
      const actor=accounts?office?.staffId:input.actor || 'staff_1';
      if(path==='/api/portal/revoke'){
        domain.requireStaff(store.read(),actor,['admin','operator']);
        const unitId=String(input.unitId||'');
        if(!store.read().units.some(u=>u.id===unitId))throw new Error('Unidad inexistente');
        const revoked=store.auth.revokeSessions(unitId);
        store.mutate(s=>audit(s,'Accesos al portal revocados',`${unitId} · ${revoked} sesiones`,actor));
        return send(res,200,{revoked,unitId});
      }
      if(path.startsWith('/api/portal/')){
        if(path==='/api/portal/login'){
          const unitId=String(input.unitId||'').trim();
          const usesCode=String(input.code??'').trim()!=='';
          let method='PIN';
          // Choosing a bad PIN is a typo, not a guess: it neither counts nor burns the code.
          if(usesCode)try{checkPin(input.pin);}catch(e){return send(res,401,{error:e.message});}
          try{signIn(req,()=>{
            if(!store.read().units.some(u=>u.id===unitId))throw new Error('Unidad o PIN inválido');
            if(usesCode){
              store.auth.redeemCode(unitId,input.code);
              store.auth.setPin(unitId,input.pin);
              method='código de alta';
            }else{
              store.auth.verifyPin(unitId,input.pin);
            }
          });}catch(e){if(e.status)throw e;return send(res,401,{error:e.message});}
          const session=store.auth.openSession(unitId);
          res.setHeader('Set-Cookie',residentCookieHeader(req,session.token));
          store.mutate(s=>audit(s,'Acceso al portal del vecino',`${unitId} · ${method}`,`vecino:${unitId}`));
          return send(res,200,{ok:true,unitId,expiresAt:session.expiresAt});
        }
        if(!residentSession)return send(res,401,{error:'Ingresá con el código de tu unidad'});
        if(path==='/api/portal/logout'){
          store.auth.closeSession(residentToken);
          res.setHeader('Set-Cookie',residentCookieHeader(req,'',0));
          return send(res,200,{ok:true});
        }
        if(path==='/api/portal/claims')return send(res,201,portalClaim(store,residentSession.unitId,input));
        if(path==='/api/portal/notices')return send(res,201,portalNotice(store,residentSession.unitId,input));
        return send(res,404,{error:'Ruta inexistente'});
      }
      if(path==='/api/assistant'){
        const identity=identityFor(store.read(),String(input.sender || ''),input.channel || 'whatsapp');
        // The simulator must not lend someone else's permissions.
        if(accounts && identity.kind==='staff' && identity.staffId!==actor)return send(res,403,{error:'Solo podés usar el asistente con tu propia identidad de la oficina'});
        if(accounts && identity.kind==='client')store.mutate(s=>audit(s,'Conversación de cliente simulada',identity.unitId,actor));
        const result=await reply(store,identity,String(input.text || ''),{forceDemo:!!input.forceDemo});return send(res,200,result);
      }
      domain.requireStaff(store.read(),actor);
      if(path==='/api/buildings')return send(res,201,store.mutate(s=>{
        domain.requireStaff(s,actor,['admin']);if(!/^\d{2}$/.test(input.id)||s.buildings.some(b=>b.id===input.id))throw new Error('Código de consorcio inválido o existente');
        if(!input.name?.trim()||!input.address?.trim()||!input.bankAccount?.trim()||!input.bankAlias?.trim()||s.buildings.some(b=>b.bankAccount===input.bankAccount.trim()))throw new Error('Completá los datos y usá una cuenta única por consorcio');
        const b={id:input.id,name:input.name.trim().slice(0,100),address:input.address.trim().slice(0,200),bankAccount:input.bankAccount.trim().slice(0,100),bankAlias:input.bankAlias.trim().slice(0,100),surchargeBps:integer(cents(input.surcharge),0,10000)};s.buildings.push(b);audit(s,'Consorcio creado',b.id,actor);return b;
      }));
      if(path==='/api/units')return send(res,201,store.mutate(s=>{
        domain.requireStaff(s,actor,['admin']);const unitId=`${input.buildingId}${input.code}`;if(!s.buildings.some(b=>b.id===input.buildingId)||!/^\d{2}$/.test(input.code)||s.units.some(u=>u.id===unitId))throw new Error('Consorcio o código de unidad inválido');
        if(!input.name?.trim()||!input.owner?.trim()||!input.transferAlias?.trim()||!/^\d{10,15}$/.test(input.phone || '')||!/^[^\s<>\r\n]+@[^\s<>\r\n]+\.[^\s<>\r\n]+$/.test(input.email || ''))throw new Error('Completá los datos de contacto y la referencia');
        const u={id:unitId,buildingId:input.buildingId,code:input.code,name:input.name.slice(0,100),owner:input.owner.slice(0,100),phone:input.phone,email:input.email,shareBps:integer(cents(input.share),0,10000),transferAlias:input.transferAlias.slice(0,100),aliasVerified:false,payerId:''};s.units.push(u);audit(s,'Unidad creada',u.id,actor);return u;
      }));
      if(path==='/api/staff')return send(res,201,store.mutate(s=>{
        domain.requireStaff(s,actor,['admin']);if(!input.name?.trim()||!/^\d{10,15}$/.test(input.phone || '')||!['admin','accountant','operator'].includes(input.role)||s.staff.some(x=>x.phone===input.phone))throw new Error('Nombre, número o función inválidos');
        const staff={id:id('staff'),name:input.name.trim().slice(0,100),phone:input.phone,role:input.role,active:true};s.staff.push(staff);audit(s,'Persona autorizada agregada',staff.name,actor);return staff;
      }));
      if(path==='/api/access/invite')return send(res,201,(()=>{
        const s=store.read();domain.requireStaff(s,actor,['admin']);const person=s.staff.find(x=>x.id===input.staffId);const invite=store.staffAuth.invite(person);
        store.mutate(s=>audit(s,'Código de acceso a la oficina generado',person.name,actor));return {staffId:person.id,...invite};
      })());
      const staffMatch=/^\/api\/staff\/([^/]+)$/.exec(path);if(staffMatch && req.method==='PATCH'){
        const before=store.read().staff.find(x=>x.id===staffMatch[1])?.active;
        const person=store.mutate(s=>domain.setStaffActive(s,staffMatch[1],input.active,actor));
        // Also when reactivating: a restored backup can leave an old account behind.
        if(!person.active || !before)store.staffAuth.revoke(person.id);
        return send(res,200,person);
      }
      if(path==='/api/adjustments')return send(res,201,store.mutate(s=>{
        domain.requireStaff(s,actor,['admin','accountant']);if(!s.units.some(u=>u.id===input.unitId)||String(input.description||'').trim().length<10)throw new Error('Seleccioná unidad y explicá el motivo del ajuste');
        const amount=cents(input.amount);if(!amount)throw new Error('El ajuste no puede ser cero');const entry={id:id('ledger'),unitId:input.unitId,period:dateAR().slice(0,7),date:dateAR(),type:'adjustment',amount,description:input.description.trim().slice(0,300),approvedBy:actor};s.ledger.push(entry);audit(s,'Ajuste contable registrado',`${input.unitId} · ${money(amount)} · ${entry.description}`,actor);return entry;
      }));
      if(path==='/api/claims')return send(res,201,store.mutate(s=>domain.createClaim(s,input,actor)));
      const claimMatch=/^\/api\/claims\/([^/]+)$/.exec(path);if(claimMatch)return send(res,200,store.mutate(s=>domain.updateClaim(s,claimMatch[1],input,actor)));
      if(path==='/api/providers')return send(res,201,store.mutate(s=>domain.addProvider(s,input,actor)));
      const providerMatch=/^\/api\/providers\/([^/]+)$/.exec(path);if(providerMatch && req.method==='PATCH')return send(res,200,store.mutate(s=>domain.updateProvider(s,providerMatch[1],input,actor)));
      if(path==='/api/approvals')return send(res,201,store.mutate(s=>domain.requestApproval(s,input.claimId,input.providerId,actor)));
      if(path==='/api/approvals/decide')return send(res,200,store.mutate(s=>domain.decideApproval(s,input.id,input.decision,actor)));
      if(path==='/api/appointments'){
        if(!(await availableSlots(store)).slots.some(x=>x.start===input.start))throw new Error('El horario ya no está disponible');
        return send(res,201,store.mutate(s=>domain.bookAppointment(s,input,actor)));
      }
      if(path==='/api/payments/import')return send(res,200,store.mutate(s=>domain.importPayments(s,input,actor)));
      if(path==='/api/payments/post')return send(res,200,store.mutate(s=>domain.postPayment(s,input.id,input.unitId,actor)));
      if(path==='/api/payments/discard')return send(res,200,store.mutate(s=>domain.discardPayment(s,input,actor)));
      if(path==='/api/payments/credit')return send(res,200,store.mutate(s=>domain.creditLatePayment(s,input,actor)));
      if(path==='/api/notices/review')return send(res,200,store.mutate(s=>domain.reviewNotice(s,input.id,actor)));
      if(path==='/api/payments/reconcile')return send(res,200,store.mutate(s=>domain.reconcileExact(s,input.buildingId,actor)));
      if(path==='/api/expenses/delete')return send(res,200,store.mutate(s=>domain.deleteExpense(s,input.id,actor)));
      const expenseMatch=/^\/api\/expenses\/([^/]+)$/.exec(path);if(expenseMatch && req.method==='PATCH')return send(res,200,store.mutate(s=>domain.updateExpense(s,expenseMatch[1],input,actor)));
      if(path==='/api/expenses')return send(res,201,store.mutate(s=>domain.addExpense(s,input,actor)));
      if(path==='/api/liquidations/preview'){domain.requireStaff(store.read(),actor,['admin','accountant']);return send(res,200,domain.previewLiquidation(store.read(),input));}
      if(path==='/api/liquidations/issue')return send(res,201,store.mutate(s=>domain.issueLiquidation(s,input,actor)));
      if(path==='/api/periods/close')return send(res,200,store.mutate(s=>domain.closePeriod(s,input.id,actor)));
      if(path==='/api/invoices/distribute')return send(res,200,store.mutate(s=>{
        domain.requireStaff(s,actor,['admin','accountant']);let count=0;for(const inv of s.invoices.filter(x=>`${x.buildingId}:${x.period}`===input.periodId)){domain.queue(s,'invoice_email',{invoiceId:inv.id},`invoice:${inv.id}`);count++;}if(!count)throw new Error('No hay boletas para ese período');audit(s,'Envíos de boletas preparados',`${input.periodId} · ${count}`,actor);return {queued:count};
      }));
      if(path==='/api/outbox/dispatch'){domain.requireStaff(store.read(),actor,['admin']);return send(res,200,await dispatch(store,input.id));}
      if(path==='/api/outbox/retry')return send(res,200,store.mutate(s=>{
        domain.requireStaff(s,actor,['admin']);const o=s.outbox.find(x=>x.id===input.id);if(!o || !['simulated','uncertain','blocked'].includes(o.status))throw new Error('No se puede reintentar ese envío');if(o.status==='uncertain' && input.verifiedNotSent!==true)throw new Error('Verificá primero que el servicio no haya recibido la operación');o.status='queued';delete o.error;audit(s,'Reintento preparado',o.id,actor);return o;
      }));
      if(path==='/api/reminders')return send(res,201,store.mutate(s=>domain.prepareReminders(s,input,actor)));
      if(path==='/api/gmail/statements'){domain.requireStaff(store.read(),actor,['admin','accountant']);return send(res,200,await pollStatements(store));}
      if(path==='/api/gmail/import'){domain.requireStaff(store.read(),actor,['admin']);return send(res,200,await pollGmail(store));}
      if(path==='/api/inbox/retry')return send(res,200,store.mutate(s=>{domain.requireStaff(s,actor,['admin']);const i=s.inbox.find(x=>x.channel==='whatsapp' && x.sourceId===input.sourceId && x.status==='failed');if(!i)throw new Error('Mensaje no disponible para reintento');i.status='queued';delete i.error;audit(s,'Procesamiento reintentado',i.sourceId,actor);return {ok:true};}));
      if(path==='/api/inbox/resolve')return send(res,200,store.mutate(s=>{
        const i=s.inbox.find(x=>x.sourceId===input.sourceId && x.channel===input.channel && x.status==='unidentified');if(!i)throw new Error('Mensaje no encontrado');s.inbox=s.inbox.filter(x=>x!==i);return domain.createClaim(s,{unitId:input.unitId,channel:i.channel,text:i.text,title:i.title,sender:i.sender,sourceId:i.sourceId},actor);
      }));
      if(path==='/api/access-codes'){
        domain.requireStaff(store.read(),actor,['admin','operator']);
        const unitId=String(input.unitId||'');
        if(!store.read().units.some(u=>u.id===unitId))throw new Error('Unidad inexistente');
        const code=store.auth.issueCode(unitId);
        store.mutate(s=>audit(s,'Código de acceso al portal generado',`${unitId} · vence ${code.expiresAt}`,actor));
        return send(res,201,{unitId,...code});
      }
      if(path==='/api/settings')return send(res,200,store.mutate(s=>{
        domain.requireStaff(s,actor,['admin']);
        if(input.providerPhone!==undefined || input.providerConsent!==undefined)throw new Error('Los datos del proveedor se cambian en /api/providers');
        if(input.employeeGroupName!==undefined)s.settings.employeeGroupName=String(input.employeeGroupName).slice(0,100);
        if(input.testInvoices!==undefined)s.settings.testInvoices=!!input.testInvoices;
        if(input.staffId){const staff=s.staff.find(x=>x.id===input.staffId);if(!staff)throw new Error('Empleado inexistente');const phone=String(input.phone || '').replace(/\D/g,'');if(!/^\d{10,15}$/.test(phone)||s.staff.some(x=>x.id!==staff.id && x.phone===phone))throw new Error('Número inválido o duplicado');staff.phone=phone;}
        if(input.unitId){const u=s.units.find(x=>x.id===input.unitId);if(!u)throw new Error('Unidad inexistente');if(input.aliasVerified!==undefined)u.aliasVerified=!!input.aliasVerified;if(input.transferAlias!==undefined)u.transferAlias=String(input.transferAlias).trim().slice(0,100);if(input.payerId!==undefined)u.payerId=String(input.payerId).trim().slice(0,100);if(input.share!==undefined)u.shareBps=integer(cents(input.share),0,10000);if(input.email!==undefined){if(!/^[^\s<>\r\n]+@[^\s<>\r\n]+\.[^\s<>\r\n]+$/.test(input.email))throw new Error('Email inválido');u.email=input.email;}if(input.phone!==undefined){const phone=String(input.phone).replace(/\D/g,'');if(!/^\d{10,15}$/.test(phone))throw new Error('Número inválido');u.phone=phone;}}
        audit(s,'Configuración actualizada','Referencias, contactos o permisos',actor);return {ok:true};
      }));
      return send(res,404,{error:'Ruta inexistente'});
    }
    if(req.method==='GET'){
      // A presentation carries its own sample statement, dated relative to the day it was created.
      const statement=path==='/fixtures/pagos.csv' && store.read().settings.presentation?.statement;
      if(statement)return send(res,200,statement,'text/csv; charset=utf-8');
      const files={'/':'index.html','/app.js':'app.js','/style.css':'style.css','/portal':'portal.html','/portal.js':'portal.js','/portal.css':'portal.css','/fixtures/pagos.csv':'../fixtures/pagos.csv'};const file=files[path];
      if(file){const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.csv':'text/csv; charset=utf-8'}[extname(file)];return send(res,200,readFileSync(resolve(root,'public',file)),mime);}
    }
    return send(res,404,{error:'No encontrado'});
  }catch(e){
    const text=String(e.message || '');
    const external=/sk-or-|API key|RESOURCE_EXHAUSTED|generativelanguage|https?:\/\/|api[_-]?key=|AIza|request body|response body/i.test(text);
    if(e.retryAfter)res.setHeader('Retry-After',String(e.retryAfter));
    send(res,e.status || 400,{error:external?'El proveedor no completó la solicitud. Revisá la configuración y la cuota del servicio.':text || 'No se pudo completar la operación'});
  }
});
const inboxTimer=setInterval(()=>{void processWhatsapp(store);},1000);inboxTimer.unref();
server.listen(port,process.env.LISTEN_HOST || '127.0.0.1',()=>console.log(`Consorcio disponible en http://localhost:${port} · ${integrationStatus().aiConfigured?integrationStatus().aiLabel+' configurado':'modo de prueba sin IA'}`));
const outboxTimer=setInterval(()=>{void processOutbox(store).catch(()=>{});},3000);outboxTimer.unref();
const backupTimer=setInterval(()=>backups?.run(),600000);backupTimer.unref();backups?.run();
function shutdown(){clearInterval(backupTimer);clearInterval(inboxTimer);clearInterval(outboxTimer);server.close(()=>{store.close();process.exit(0);});}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
