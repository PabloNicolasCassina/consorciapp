import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.mjs';
import { ingestWhatsapp, processWhatsapp, pollGmail, dispatch, processOutbox, integrationStatus } from '../src/integrations.mjs';
import { queue, updateClaim, requestApproval, decideApproval } from '../src/domain.mjs';
import { trelloMap } from '../src/trello.mjs';
import { trelloSyncNote } from '../src/delivery.mjs';

test('WhatsApp guarda antes de procesar, deduplica y conserva el vínculo al reclamo', async () => {
  const original=process.env.WHATSAPP_PHONE_ID;process.env.WHATSAPP_PHONE_ID='test-phone';
  const provider=process.env.AI_PROVIDER;process.env.AI_PROVIDER='demo';
  const store=openStore(':memory:');
  const payload={entry:[{changes:[{value:{metadata:{phone_number_id:'test-phone'},messages:[{id:'wa-test',from:'5493510000001',type:'text',text:{body:'Tengo una inundación en el departamento'}}]}}]}]};
  try {
    assert.equal(ingestWhatsapp(store,payload)[0].status,'queued');assert.equal(store.read().inbox[0].status,'queued');
    assert.equal(ingestWhatsapp(store,payload).length,0);
    await processWhatsapp(store);const s=store.read();const received=s.inbox.find(i=>i.sourceId==='wa-test');
    assert.equal(received.status,'handled');assert.ok(received.claimId);assert.equal(s.claims.length,3);
    assert.equal(s.outbox.filter(x=>x.type==='whatsapp_reply').length,1);
    await processWhatsapp(store);assert.equal(store.read().claims.length,3);
  } finally { store.close();if(original===undefined)delete process.env.WHATSAPP_PHONE_ID;else process.env.WHATSAPP_PHONE_ID=original;if(provider===undefined)delete process.env.AI_PROVIDER;else process.env.AI_PROVIDER=provider; }
});
test('un fallo de permisos queda registrado para revisión sin perder el mensaje', async () => {
  const original=process.env.WHATSAPP_PHONE_ID;process.env.WHATSAPP_PHONE_ID='test-phone';const store=openStore(':memory:');
  const payload={entry:[{changes:[{value:{metadata:{phone_number_id:'test-phone'},messages:[{id:'denied',from:'5493510000001',type:'text',text:{body:'AUTORIZAR approval_demo'}}]}}]}]};
  try {ingestWhatsapp(store,payload);await processWhatsapp(store);assert.equal(store.read().inbox[0].status,'failed');assert.equal(store.read().approvals[0].status,'pending');}
  finally {store.close();if(original===undefined)delete process.env.WHATSAPP_PHONE_ID;else process.env.WHATSAPP_PHONE_ID=original;}
});
test('Gmail recorre páginas y continúa desde el cursor; respuestas del mismo hilo actualizan el reclamo', async () => {
  const names=['INTEGRATIONS_MODE','GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','GOOGLE_REFRESH_TOKEN','GMAIL_QUERY'];
  const old=Object.fromEntries(names.map(n=>[n,process.env[n]]));Object.assign(process.env,{INTEGRATIONS_MODE:'live',GOOGLE_CLIENT_ID:'test-client',GOOGLE_CLIENT_SECRET:'test-secret',GOOGLE_REFRESH_TOKEN:'test-refresh',GMAIL_QUERY:'label:reclamos'});
  const originalFetch=globalThis.fetch;const pages=[];const store=openStore(':memory:');
  globalThis.fetch=async value=>{
    const url=new URL(String(value));let body;
    if(url.hostname==='oauth2.googleapis.com')body={access_token:'test-access',expires_in:3600};
    else if(url.pathname.endsWith('/messages')){const page=Number(url.searchParams.get('pageToken') || 1);pages.push(page);body={messages:[{id:'mail-'+page}],...(page<6?{nextPageToken:String(page+1)}:{})};}
    else {const index=url.pathname.split('-').at(-1);body={threadId:'same-thread',payload:{mimeType:'text/plain',body:{data:Buffer.from('Reclamo de prueba, mensaje '+index).toString('base64url')},headers:[{name:'From',value:'Lucía <unidad01@example.com>'},{name:'Subject',value:'Reclamo'}]}};}
    return new Response(JSON.stringify(body),{status:200,headers:{'Content-Type':'application/json'}});
  };
  try {
    const first=await pollGmail(store);assert.equal(first.imported,5);assert.equal(first.hasMore,true);assert.equal(store.read().settings.gmailCursor.pageToken,'6');
    const second=await pollGmail(store);assert.equal(second.imported,1);assert.equal(second.hasMore,false);assert.deepEqual(pages,[1,2,3,4,5,6]);
    const claim=store.read().claims.find(c=>c.title==='Reclamo');assert.equal(claim.messages.length,6);assert.equal(store.read().claims.length,3);
    await pollGmail(store);assert.equal(store.read().claims.length,3);
  } finally {globalThis.fetch=originalFetch;store.close();for(const name of names){if(old[name]===undefined)delete process.env[name];else process.env[name]=old[name];}}
});

test('Trello crea una sola tarjeta y la mueve por los estados, conservando etiquetas ajenas a la prioridad', async () => {
  const keys=['INTEGRATIONS_MODE','TRELLO_KEY','TRELLO_TOKEN','TRELLO_LIST_ID','TRELLO_BOARD_ID','TRELLO_LIST_IDS','TRELLO_PRIORITY_LABEL_IDS'];
  const old=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  const states=['nuevo','pendiente_autorizacion','en_atencion','esperando_cliente','resuelto'];
  const lists=Object.fromEntries(states.map((status,index)=>[status,String(index+1).repeat(24)]));
  const labels={normal:'6'.repeat(24),alta:'7'.repeat(24),critica:'8'.repeat(24)};
  Object.assign(process.env,{INTEGRATIONS_MODE:'live',TRELLO_KEY:'test-key',TRELLO_TOKEN:'test-token',TRELLO_LIST_ID:lists.nuevo,TRELLO_BOARD_ID:'a'.repeat(24),TRELLO_LIST_IDS:JSON.stringify(lists),TRELLO_PRIORITY_LABEL_IDS:JSON.stringify(labels)});
  const originalFetch=globalThis.fetch;const store=openStore(':memory:');const writes=[];let cardLabels=[];
  const manualLabel='9'.repeat(24);
  globalThis.fetch=async (url,options)=>{
    assert.equal(new URL(String(url)).hostname,'api.trello.com');
    let result;
    if(options.method==='GET') result={idBoard:process.env.TRELLO_BOARD_ID,idLabels:[...cardLabels,manualLabel]};
    else {
      const data=Object.fromEntries(options.body);writes.push({method:options.method,...data});
      cardLabels=data.idLabels.split(',');
      result={id:'b'.repeat(24),shortUrl:'https://trello.com/c/test-card'};
    }
    return new Response(JSON.stringify(result),{headers:{'Content-Type':'application/json'}});
  };
  try {
    const claimId='REC-1002';
    const first=store.mutate(s=>queue(s,'trello',{claimId},'first'));
    await dispatch(store,first.id);
    assert.equal(writes[0].idList,lists.nuevo);assert.equal(writes[0].idLabels,labels.normal);
    const approval=store.mutate(s=>requestApproval(s,claimId,'provider_1','staff_1'));
    let item=store.read().outbox.filter(x=>x.type==='trello'&&x.status==='queued').at(-1);
    await dispatch(store,item.id);assert.equal(writes.at(-1).idList,lists.pendiente_autorizacion);
    store.mutate(s=>decideApproval(s,approval.id,'approve','staff_1'));
    item=store.read().outbox.filter(x=>x.type==='trello'&&x.status==='queued').at(-1);
    await dispatch(store,item.id);assert.equal(writes.at(-1).idList,lists.en_atencion);
    for(const status of ['esperando_cliente','resuelto']) {
      store.mutate(s=>updateClaim(s,claimId,{status,priority:'critica'},'staff_1'));
      item=store.read().outbox.filter(x=>x.type==='trello'&&x.status==='queued').at(-1);
      await dispatch(store,item.id);assert.equal(writes.at(-1).idList,lists[status]);
    }
    assert.equal(writes.filter(x=>x.method==='POST').length,1);
    assert.equal(writes.filter(x=>x.method==='PUT').length,4);
    assert.deepEqual(new Set(writes.at(-1).idLabels.split(',')),new Set([manualLabel,labels.critica]));
    assert.match(writes[0].name,/REC-1002.*Porres.*3003/);
    assert.ok(writes.every(x=>!('token' in x)&&!('key' in x)));
    assert.equal(store.read().claims.find(c=>c.id===claimId).trelloId,'b'.repeat(24));
  } finally {globalThis.fetch=originalFetch;store.close();for(const key of keys){if(old[key]===undefined)delete process.env[key];else process.env[key]=old[key];}}
});

test('un mapeo de listas incompleto se rechaza en lugar de mover un reclamo a otra etapa', () => {
  assert.throws(()=>trelloMap('TRELLO_LIST_IDS',['nuevo','resuelto'],{TRELLO_LIST_IDS:JSON.stringify({nuevo:'1'.repeat(24)})}),/Configuración inválida/);
});

test('Trello automático funciona con modo general demo y no procesa correos ni contactos', async () => {
  const names=['INTEGRATIONS_MODE','AUTO_DISPATCH','TRELLO_MODE','TRELLO_AUTO_DISPATCH','TRELLO_KEY','TRELLO_TOKEN','TRELLO_LIST_ID','TRELLO_LIST_IDS','TRELLO_PRIORITY_LABEL_IDS'];
  const old=Object.fromEntries(names.map(n=>[n,process.env[n]]));
  Object.assign(process.env,{INTEGRATIONS_MODE:'demo',AUTO_DISPATCH:'false',TRELLO_MODE:'live',TRELLO_AUTO_DISPATCH:'true',TRELLO_KEY:'test-key',TRELLO_TOKEN:'test-token',TRELLO_LIST_ID:'1'.repeat(24),TRELLO_LIST_IDS:'',TRELLO_PRIORITY_LABEL_IDS:''});
  const store=openStore(':memory:');const originalFetch=globalThis.fetch;let calls=0;
  globalThis.fetch=async (url,options)=>{calls++;assert.equal(String(url),'https://api.trello.com/1/cards');assert.equal(options.method,'POST');return new Response(JSON.stringify({id:'a'.repeat(24),shortUrl:'https://trello.com/c/test-live'}),{headers:{'Content-Type':'application/json'}});};
  try {
    const email=store.mutate(s=>queue(s,'invoice_email',{invoiceId:s.invoices[0].id},'email'));
    const contact=store.mutate(s=>queue(s,'provider_contact',{providerId:'provider_1'},'contact'));
    const trello=store.mutate(s=>queue(s,'trello',{claimId:'REC-1002'},'trello-auto'));
    assert.match(trelloSyncNote(store.read(),'REC-1002'),/automáticamente/);
    await processOutbox(store);
    assert.equal(store.read().outbox.find(o=>o.id===trello.id).status,'sent');
    assert.equal(store.read().outbox.find(o=>o.id===email.id).status,'queued');
    assert.equal(store.read().outbox.find(o=>o.id===contact.id).status,'queued');
    await processOutbox(store);assert.equal(calls,1,'No debe reprocesar ni enviar otros servicios');
    assert.match(trelloSyncNote(store.read(),'REC-1002'),/confirmó/);
    assert.equal(integrationStatus().mode,'demo');assert.equal(integrationStatus().trelloMode,'live');
    await dispatch(store,email.id);assert.equal(store.read().outbox.find(o=>o.id===email.id).status,'simulated');assert.equal(calls,1);
  } finally {globalThis.fetch=originalFetch;store.close();for(const name of names){if(old[name]===undefined)delete process.env[name];else process.env[name]=old[name];}}
});
