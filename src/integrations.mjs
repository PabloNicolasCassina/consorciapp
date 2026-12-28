import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { audit, now } from './store.mjs';
import { SLOT_OPTIONS, createClaim, importPayments, localSlots, queue, requireActive } from './domain.mjs';
import { identityFor, reply } from './assistant.mjs';
import { invoicePDF } from './pdf.mjs';
import { money } from './money.mjs';
import { aiConfig } from './ai-config.mjs';
import { claimLists, priorityLabels, trelloMap, trelloRequest } from './trello.mjs';
import { deliveryMode, automaticDelivery } from './delivery.mjs';

export function integrationStatus(env = process.env) {
  const globalLive = env.INTEGRATIONS_MODE === 'live';
  const trelloLive = deliveryMode('trello', env) === 'live';
  const deliverySummary = !globalLive && trelloLive ? 'Trello activo · WhatsApp, Gmail y Calendar simulados' : globalLive && !trelloLive ? 'Trello simulado · otras integraciones en modo real' : globalLive ? 'Integraciones en modo real' : 'Los envíos externos están simulados';
  return { mode: globalLive ? 'live' : 'demo', trelloMode: trelloLive ? 'live' : 'demo', trelloAutoDispatch: automaticDelivery('trello', env), deliverySummary, ...aiConfig(env), gemini: !!env.GEMINI_API_KEY, openrouter: !!env.OPENROUTER_API_KEY, trello: !!(env.TRELLO_KEY && env.TRELLO_TOKEN && env.TRELLO_LIST_ID), gmail: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN), calendar: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN && env.GOOGLE_CALENDAR_ID), whatsapp: !!(env.WHATSAPP_TOKEN && env.WHATSAPP_PHONE_ID && env.WHATSAPP_APP_SECRET && env.WHATSAPP_VERIFY_TOKEN), groups: false };
}
export function validSignature(raw, header, secret) {
  if (!secret || !/^sha256=[0-9a-f]{64}$/.test(header || '')) return false;
  const expected = createHmac('sha256', secret).update(raw).digest(); return timingSafeEqual(expected, Buffer.from(header.slice(7), 'hex'));
}
async function jsonFetch(url, options = {}) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`El servicio rechazó la operación (HTTP ${res.status}). Revisá credenciales y permisos.`);
  return data;
}
let tokenCache;
export async function googleToken() {
  if (tokenCache?.until > Date.now()) return tokenCache.token;
  if (!integrationStatus().gmail) throw new Error('Faltan credenciales OAuth de Google');
  const data = await jsonFetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type':'application/x-www-form-urlencoded' }, body: new URLSearchParams({client_id:process.env.GOOGLE_CLIENT_ID,client_secret:process.env.GOOGLE_CLIENT_SECRET,refresh_token:process.env.GOOGLE_REFRESH_TOKEN,grant_type:'refresh_token'}) });
  if (!data.access_token) throw new Error('Google no devolvió un token');
  tokenCache = { token: data.access_token, until: Date.now() + (data.expires_in - 60) * 1000 }; return data.access_token;
}
const googleHeaders = async () => ({ Authorization: `Bearer ${await googleToken()}`, 'Content-Type':'application/json' });

export async function availableSlots(store) {
  // Google is filtered over the whole horizon: a busy morning must not hide later openings.
  const slots = localSlots(store.read(), new Date(), Infinity);
  if (process.env.INTEGRATIONS_MODE !== 'live' || !integrationStatus().calendar || !slots.length) return { slots: slots.slice(0, SLOT_OPTIONS), source: 'local' };
  const data = await jsonFetch('https://www.googleapis.com/calendar/v3/freeBusy', { method:'POST', headers:await googleHeaders(), body:JSON.stringify({timeMin:slots[0].start,timeMax:slots.at(-1).end,timeZone:'America/Argentina/Cordoba',items:[{id:process.env.GOOGLE_CALENDAR_ID}]}) });
  const result = data.calendars?.[process.env.GOOGLE_CALENDAR_ID];
  if (!result || result.errors) throw new Error('No se pudo verificar disponibilidad en Google Calendar');
  return {slots:slots.filter(x => !result.busy.some(b => new Date(b.start) < new Date(x.end) && new Date(b.end) > new Date(x.start))).slice(0,SLOT_OPTIONS),source:'google'};
}
async function syncTrello(store, item) {
  if (!integrationStatus().trello) throw new Error('Trello no está conectado');
  const s = store.read(); const claim = s.claims.find(c => c.id === item.payload.claimId); if (!claim) throw new Error('Reclamo inexistente');
  const unit = s.units.find(u => u.id === claim.unitId);
  const building = s.buildings.find(b => b.id === unit.buildingId);
  const lists = trelloMap('TRELLO_LIST_IDS', claimLists.map(x => x.status));
  const labels = trelloMap('TRELLO_PRIORITY_LABEL_IDS', priorityLabels.map(x => x.priority));
  const desc = `Consorcio: ${building.name}\nUnidad: ${unit.id} · ${unit.name}\nCanal: ${claim.channel}\nPrioridad: ${claim.priority}\nEstado: ${claimLists.find(x=>x.status===claim.status)?.name || claim.status}\nResponsable: ${s.staff.find(x=>x.id===claim.assignee)?.name || 'Sin asignar'}\n\n${claim.description}\n\nMensajes:\n${claim.messages.map(m=>`${m.at} (${m.channel}) ${m.text}`).join('\n\n')}`;
  const body = { name: `[${claim.id}] ${building.name} · ${unit.id} · ${claim.title}`, desc };
  if (lists) {
    if (!lists[claim.status]) throw new Error('El estado del reclamo no tiene lista de Trello');
    body.idList = lists[claim.status];
  } else if (!claim.trelloId) body.idList = process.env.TRELLO_LIST_ID;
  if (labels) {
    if (!labels[claim.priority]) throw new Error('La prioridad del reclamo no tiene etiqueta de Trello');
    const existing = claim.trelloId ? await trelloRequest(`/cards/${encodeURIComponent(claim.trelloId)}?fields=idLabels,idBoard`) : { idLabels: [] };
    if (existing.idBoard && process.env.TRELLO_BOARD_ID && existing.idBoard !== process.env.TRELLO_BOARD_ID) throw new Error('La tarjeta pertenece a otro tablero');
    body.idLabels = [...new Set([...existing.idLabels.filter(label => !Object.values(labels).includes(label)), labels[claim.priority]])].join(',');
  }
  const result = await trelloRequest(`/cards${claim.trelloId ? '/' + encodeURIComponent(claim.trelloId) : ''}`, { method: claim.trelloId ? 'PUT' : 'POST', body });
  store.mutate(s => { const c = s.claims.find(x=>x.id===claim.id); c.trelloId=result.id; c.trelloUrl=result.shortUrl || result.url; });
  return {id:result.id,url:result.shortUrl || result.url};
}
async function syncCalendar(store,item) {
  if (!integrationStatus().calendar) throw new Error('Google Calendar no está conectado');
  const s=store.read(); const a=s.appointments.find(x=>x.id===item.payload.appointmentId); if (!a || a.status==='cancelled') throw new Error('La cita ya no está activa');
  const claim=s.claims.find(x=>x.id===a.claimId);
  const eventId=createHash('sha256').update(a.id).digest('hex');
  const url=`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(process.env.GOOGLE_CALENDAR_ID)}/events`;
  // A deterministic event ID prevents duplicate events after a network interruption.
  const existing=await fetch(`${url}/${eventId}`,{headers:await googleHeaders(),signal:AbortSignal.timeout(15000)});
  if(existing.ok) return existing.json();
  if(existing.status!==404) throw new Error('No se pudo verificar si la cita ya existe en Google');
  const busy=await jsonFetch('https://www.googleapis.com/calendar/v3/freeBusy',{method:'POST',headers:await googleHeaders(),body:JSON.stringify({timeMin:a.start,timeMax:a.end,items:[{id:process.env.GOOGLE_CALENDAR_ID}]})});
  const cal=busy.calendars?.[process.env.GOOGLE_CALENDAR_ID]; if(!cal || cal.errors || cal.busy.length) throw new Error('El horario está ocupado o no se pudo verificar');
  const event=await jsonFetch(url,{method:'POST',headers:await googleHeaders(),body:JSON.stringify({id:eventId,summary:`${claim.id} · ${claim.title}`,description:`Unidad ${claim.unitId}. Reserva de atención de la administración.`,start:{dateTime:a.start,timeZone:'America/Argentina/Cordoba'},end:{dateTime:a.end,timeZone:'America/Argentina/Cordoba'}})});
  return event;
}
export async function sendWhatsapp(store, payload) {
  if (!integrationStatus().whatsapp) throw new Error('WhatsApp Business no está conectado');
  const s=store.read();
  const withinWindow=s.inbox.some(x=>x.channel==='whatsapp' && x.sender===payload.to && Date.now()-new Date(x.at).getTime()<24*3600000);
  let body;
  if(withinWindow) body={messaging_product:'whatsapp',to:payload.to,type:'text',text:{body:payload.text}};
  else {
    if(!process.env.WHATSAPP_NOTIFICATION_TEMPLATE) throw new Error('Se necesita una plantilla aprobada para iniciar el contacto fuera de la ventana de atención');
    // Meta rejects template parameters containing line breaks, tabs or long runs of spaces.
    body={messaging_product:'whatsapp',to:payload.to,type:'template',template:{name:process.env.WHATSAPP_NOTIFICATION_TEMPLATE,language:{code:process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'es_AR'},components:[{type:'body',parameters:[{type:'text',text:payload.text.replace(/\s+/g,' ').trim()}]}]}};
  }
  return jsonFetch(`https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v26.0'}/${encodeURIComponent(process.env.WHATSAPP_PHONE_ID)}/messages`,{method:'POST',headers:{Authorization:`Bearer ${process.env.WHATSAPP_TOKEN}`,'Content-Type':'application/json'},body:JSON.stringify(body)});
}
async function sendInvoice(store,item) {
  if(!integrationStatus().gmail) throw new Error('Gmail no está conectado');
  const s=store.read(); const inv=s.invoices.find(x=>x.id===item.payload.invoiceId); const unit=s.units.find(x=>x.id===inv?.unitId);
  if(!inv || !unit || !/^[^\s<>\r\n]+@[^\s<>\r\n]+\.[^\s<>\r\n]+$/.test(unit.email)) throw new Error('Email de la unidad inválido');
  const pdf=await invoicePDF(s,inv.id); const boundary=`consorcio_${inv.id}`;
  const subject=Buffer.from(`Expensas ${inv.period} · Unidad ${unit.id}`).toString('base64');
  const message=[`To: ${unit.email}`,`Subject: =?UTF-8?B?${subject}?=`,'MIME-Version: 1.0',`Content-Type: multipart/mixed; boundary="${boundary}"`,'',`--${boundary}`,'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',Buffer.from(`Adjuntamos tu boleta. Primer vencimiento ${inv.due1}: ${money(inv.totalCents)}. Segundo vencimiento ${inv.due2}: ${money(inv.secondCents)}. Consultá a la administración si registraste un pago posterior a la emisión.`).toString('base64'),`--${boundary}`,'Content-Type: application/pdf',`Content-Disposition: attachment; filename="${inv.id}.pdf"`,'Content-Transfer-Encoding: base64','',pdf.toString('base64').match(/.{1,76}/g).join('\r\n'),`--${boundary}--`].join('\r\n');
  return jsonFetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send',{method:'POST',headers:await googleHeaders(),body:JSON.stringify({raw:Buffer.from(message).toString('base64url')})});
}

let dispatching=false;
export async function dispatch(store,itemId) {
  if(dispatching) throw Object.assign(new Error('Ya hay un envío en curso'),{status:409});
  const item=store.read().outbox.find(x=>x.id===itemId); if(!item || item.status!=='queued') throw new Error('El envío no está pendiente');
  // Provider data can change while the contact waits in the queue.
  dispatching=true; let recipient=item.payload.to;
  try {
    if(item.type==='employee_group') {
      store.mutate(s=>{ const o=s.outbox.find(x=>x.id===itemId); o.status='manual'; o.note='Copiá el mensaje al grupo de empleados. Esta versión no envía a grupos de WhatsApp.'; });
      return {status:'manual'};
    }
    if(deliveryMode(item.type)!=='live') {
      store.mutate(s=>{ const o=s.outbox.find(x=>x.id===itemId); o.status='simulated'; o.sentAt=now(); audit(s,'Envío simulado',`${item.type} · no se contactó ningún servicio`); });
      return {status:'simulated'};
    }
    // Check preconditions before marking an external request in progress.
    if(item.type==='provider_contact') {
      const s=store.read(); const a=s.approvals.find(x=>x.id===item.payload.approvalId); const p=s.providers.find(x=>x.id===item.payload.providerId);
      if(a?.status!=='approved' || !p?.consent) throw new Error('Se requiere autorización aprobada y consentimiento del proveedor');
      requireActive(p); recipient=p.phone;
    }
    const status=integrationStatus(); const required={trello:'trello',calendar:'calendar',invoice_email:'gmail',provider_contact:'whatsapp',whatsapp_reply:'whatsapp',payment_reminder:'whatsapp'}[item.type];
    if(!required || !status[required]) throw new Error('La integración no está configurada');
    store.mutate(s=>{const o=s.outbox.find(x=>x.id===itemId);o.status='sending';o.attempts++;});
    let result;
    if(item.type==='trello') result=await syncTrello(store,item);
    else if(item.type==='calendar') result=await syncCalendar(store,item);
    else if(item.type==='invoice_email') result=await sendInvoice(store,item);
    else result=await sendWhatsapp(store,{...item.payload,to:recipient});
    store.mutate(s=>{const o=s.outbox.find(x=>x.id===itemId);o.status='sent';o.sentAt=now();o.externalId=result.id || result.messages?.[0]?.id; if(item.type==='calendar'){const a=s.appointments.find(x=>x.id===item.payload.appointmentId);a.status='confirmed_google';a.externalId=result.id;a.url=result.htmlLink;} audit(s,'Servicio confirmó envío',`${item.type} · ${itemId}`);});
    return {status:'sent'};
  } catch(e) {
    store.mutate(s=>{const o=s.outbox.find(x=>x.id===itemId);o.status=o.status==='sending'?'uncertain':'blocked';o.error=e.message;audit(s,'Envío detenido',`${item.type} · ${e.message}`);}); throw e;
  } finally {dispatching=false;}
}

export async function processOutbox(store) {
  if (dispatching) return;
  const item = store.read().outbox.find(o => o.status === 'queued' && automaticDelivery(o.type));
  if (item) return dispatch(store, item.id);
}

function bodyText(payload) {
  if(payload.mimeType==='text/plain' && payload.body?.data) return Buffer.from(payload.body.data,'base64url').toString('utf8');
  for(const part of payload.parts || []) { const text=bodyText(part); if(text)return text; }
  return '';
}
export async function pollGmail(store) {
  if(process.env.INTEGRATIONS_MODE!=='live') throw new Error('La importación real de Gmail requiere INTEGRATIONS_MODE=live');
  const query=process.env.GMAIL_QUERY || 'label:reclamos newer_than:30d';
  const cursor=store.read().settings.gmailCursor;
  let pageToken=cursor?.query===query?cursor.pageToken:undefined;
  let imported=0,unidentified=0,pages=0;
  do {
   const list=await jsonFetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=50&q=${encodeURIComponent(query)}${pageToken?'&pageToken='+encodeURIComponent(pageToken):''}`,{headers:await googleHeaders()});
   for(const message of list.messages || []) {
    if(store.read().inbox.some(x=>x.sourceId===message.id && x.channel==='gmail')) continue;
    const data=await jsonFetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${message.id}?format=full`,{headers:await googleHeaders()});
    const headers=data.payload.headers || []; const from=headers.find(x=>x.name.toLowerCase()==='from')?.value || ''; const sender=from.match(/<([^>]+)>/)?.[1] || from.trim();
    const identity=identityFor(store.read(),sender,'gmail'); const text=(bodyText(data.payload) || data.snippet || '').slice(0,10000); const title=headers.find(x=>x.name.toLowerCase()==='subject')?.value;
    if(identity.kind==='client' && text.trim().length>=8) {
      store.mutate(s=>{
        const prior=s.inbox.find(x=>x.channel==='gmail' && x.threadId===data.threadId && x.sender===sender && x.claimId && s.claims.some(c=>c.id===x.claimId && c.unitId===identity.unitId));
        const result=createClaim(s,{unitId:identity.unitId,text,title,sourceId:message.id,claimId:prior?.claimId,channel:'gmail',sender},'gmail');
        const received=s.inbox.find(x=>x.channel==='gmail' && x.sourceId===message.id);received.threadId=data.threadId;received.sender=sender;received.claimId=result.claim.id;
      }); imported++;
    } else { store.mutate(s=>{s.inbox.push({sourceId:message.id,channel:'gmail',sender,text,title,status:'unidentified',at:now()});audit(s,'Correo pendiente de identificación',sender);}); unidentified++; }
   }
   pageToken=list.nextPageToken;pages++;
   store.mutate(s=>{s.settings.gmailCursor={query,pageToken:pageToken || null};});
  } while(pageToken && pages<5);
  return {imported,unidentified,hasMore:!!pageToken,note:pageToken?'Hay más correos; la próxima importación continuará desde la página guardada.':''};
}
// The statement arrives as CSV text in the mail body. The same importer used by
// the panel processes it, so dedupe and suggestions behave identically.
export function extractStatementCsv(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const header = lines.findIndex(line => /(^|;|,)\s*id\s*(;|,)/i.test(line) && /fecha/i.test(line) && /importe/i.test(line));
  if (header < 0) return null;
  const rows = lines.slice(header).filter(line => line.trim());
  if (rows.length < 2) return null;
  return rows.join('\n').slice(0, 2_000_000);
}

export async function pollStatements(store) {
  if (process.env.INTEGRATIONS_MODE !== 'live') throw new Error('La importación real de Gmail requiere INTEGRATIONS_MODE=live');
  const buildingId = process.env.GMAIL_STATEMENT_BUILDING_ID;
  if (!buildingId) throw new Error('Configurá GMAIL_STATEMENT_BUILDING_ID con el consorcio del extracto');
  if (!store.read().buildings.some(b => b.id === buildingId)) throw new Error('GMAIL_STATEMENT_BUILDING_ID no corresponde a un consorcio existente');
  const query = process.env.GMAIL_STATEMENT_QUERY || 'label:extractos newer_than:7d';
  const cursor = store.read().settings.statementCursor;
  let pageToken = cursor?.query === query ? cursor.pageToken : undefined;
  const result = { imported: 0, duplicates: 0, ignored: 0, errors: [], pages: 0 };
  do {
    const list = await jsonFetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=25&q=${encodeURIComponent(query)}${pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''}`, { headers: await googleHeaders() });
    for (const message of list.messages || []) {
      if (store.read().statementImports.some(item => item.sourceId === message.id)) continue;
      const data = await jsonFetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${message.id}?format=full`, { headers: await googleHeaders() });
      try {
        const csv = extractStatementCsv(bodyText(data.payload) || data.snippet || '');
        if (!csv) throw new Error('El correo no contiene un CSV con las columnas id, fecha e importe');
        const summary = store.mutate(s => {
          const actor = s.staff.find(person => person.active && person.role === 'accountant')?.id || s.staff.find(person => person.active && person.role === 'admin')?.id;
          if (!actor) throw new Error('No hay un usuario de contaduría activo para imputar el extracto');
          return importPayments(s, { buildingId, csv }, actor);
        });
        result.imported += summary.imported;
        result.duplicates += summary.duplicates;
        result.ignored += summary.ignored;
        store.mutate(s => s.statementImports.push({ id: message.id, sourceId: message.id, imported: summary.imported, duplicates: summary.duplicates, ignored: summary.ignored, error: null, at: now() }));
      } catch (e) {
        result.errors.push({ sourceId: message.id, reason: e.message });
        store.mutate(s => { s.statementImports.push({ id: message.id, sourceId: message.id, imported: 0, duplicates: 0, ignored: 0, error: e.message, at: now() }); audit(s, 'Extracto no importado', `${message.id} · ${e.message}`, 'gmail:extracto'); });
      }
    }
    pageToken = list.nextPageToken;
    result.pages++;
    store.mutate(s => { s.settings.statementCursor = { query, pageToken: pageToken || null }; });
  } while (pageToken && result.pages < 5);
  return { ...result, hasMore: !!pageToken, note: pageToken ? 'Hay más correos; la próxima importación continúa desde la página guardada.' : '' };
}

export function ingestWhatsapp(store, payload) {
  const outcomes=[];
  store.mutate(s=>{for(const entry of payload.entry || []) for(const change of entry.changes || []) {
    if(change.value?.metadata?.phone_number_id!==process.env.WHATSAPP_PHONE_ID) continue;
    for(const status of change.value.statuses || []) {const o=s.outbox.find(x=>x.externalId===status.id);if(o)o.deliveryStatus=status.status;}
    for(const msg of change.value.messages || []) {
      if(!msg.id || !/^\d{10,15}$/.test(msg.from || '') || s.inbox.some(x=>x.sourceId===msg.id && x.channel==='whatsapp')) continue;
      const text=msg.type==='text' && typeof msg.text?.body==='string'?msg.text.body.slice(0,10000):null;
      s.inbox.push({sourceId:msg.id,channel:'whatsapp',sender:msg.from,text:text || 'Mensaje no textual: requiere revisión manual.',status:text?'queued':'unidentified',attempts:0,at:now()});
      outcomes.push({id:msg.id,status:text?'queued':'unidentified'});
    }
  }});
  return outcomes;
}

let processingInbox=false;
export async function processWhatsapp(store) {
  if(processingInbox)return;
  const received=store.read().inbox.find(x=>x.channel==='whatsapp' && x.status==='queued');if(!received)return;
  processingInbox=true;
  try {
    store.mutate(s=>{const i=s.inbox.find(x=>x.sourceId===received.sourceId && x.channel==='whatsapp');i.status='processing';i.attempts=(i.attempts||0)+1;});
    const identity={...identityFor(store.read(),received.sender),messageId:received.sourceId};
    const result=await reply(store,identity,received.text);
    store.mutate(s=>{const i=s.inbox.find(x=>x.sourceId===received.sourceId && x.channel==='whatsapp');i.status=identity.kind==='unknown'?'unidentified':'handled';queue(s,'whatsapp_reply',{to:received.sender,text:result.text},`reply:${received.sourceId}`);});
    return {status:'handled',sourceId:received.sourceId};
  } catch {
    store.mutate(s=>{const i=s.inbox.find(x=>x.sourceId===received.sourceId && x.channel==='whatsapp');i.status='failed';i.error='No se completó el procesamiento. Revisá el reclamo y la configuración de IA antes de reintentar.';audit(s,'Mensaje requiere revisión',received.sourceId);});
    return {status:'failed',sourceId:received.sourceId};
  } finally {processingInbox=false;}
}
