import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { once } from 'node:events';

const folder=mkdtempSync(join(tmpdir(),'consorcio-e2e-'));
const port=33210;const base=`http://127.0.0.1:${port}`;
const child=spawn(process.execPath,['src/server.mjs'],{env:{...process.env,PORT:String(port),DATABASE_PATH:join(folder,'test.db'),GEMINI_API_KEY:'',OPENROUTER_API_KEY:'',AI_PROVIDER:'demo',INTEGRATIONS_MODE:'demo',TRELLO_MODE:'demo',TRELLO_AUTO_DISPATCH:'false',TRELLO_KEY:'',TRELLO_TOKEN:'',APP_ADMIN_TOKEN:'verify-only-token',AUTO_DISPATCH:'false'},stdio:['ignore','pipe','pipe']});
let stderr='';child.stderr.on('data',data=>stderr+=data);let browser;
try {
  await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw new Error(stderr || 'El servidor no inició');}),new Promise((_,reject)=>setTimeout(()=>reject(new Error('Timeout del servidor')),10000))]);
  async function request(path,body,expected=200){const res=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer verify-only-token',...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify({actor:'staff_1',...body})});assert.equal(res.status,expected,await res.clone().text());return res.json();}
  assert.equal((await fetch(base+'/api/state')).status,401);
  assert.equal((await fetch(base+'/api/state',{headers:{Origin:'https://untrusted.example',Authorization:'Bearer verify-only-token'}})).status,403);
  let state=await request('/api/state');
  const created=await request('/api/claims',{unitId:'3002',channel:'whatsapp',title:'Prueba integral de filtración',text:'Hay una filtración en el baño desde esta mañana'},201);
  const approval=await request('/api/approvals',{claimId:created.claim.id,providerId:'provider_1'},201);
  await request('/api/approvals/decide',{id:approval.id,decision:'approve',actor:'staff_3'},403);
  await request('/api/approvals/decide',{id:approval.id,decision:'approve'});
  await request('/api/approvals/decide',{id:approval.id,decision:'approve'},409);
  const csv=readFileSync('fixtures/pagos.csv','utf8');await request('/api/payments/import',{buildingId:'30',csv});await request('/api/payments/reconcile',{buildingId:'30'});
  state=await request('/api/state');assert.equal(state.payments.filter(p=>p.status==='posted').length,2);
  for(const p of state.payments.filter(p=>p.status==='pending'))await request('/api/payments/post',{id:p.id,unitId:'30'+p.bankId.slice(-2)});
  await request('/api/periods/close',{id:'30:2026-08'});
  await request('/api/expenses',{buildingId:'30',period:'2026-09',description:'Prueba mantenimiento',amount:'380000'},201);
  const liquidation={buildingId:'30',period:'2026-09',due1:'2027-10-20',due2:'2027-10-30'};
  const preview=await request('/api/liquidations/preview',liquidation);assert.equal(preview.rows.length,4);
  await request('/api/liquidations/issue',liquidation,201);
  state=await request('/api/state');const invoice=state.invoices.at(-1);
  const pdf=await fetch(base+`/api/invoices/${invoice.id}.pdf`,{headers:{Authorization:'Bearer verify-only-token'}});assert.equal(pdf.status,200);assert.match(pdf.headers.get('content-type'),/pdf/);
  mkdirSync('test-results',{recursive:true});writeFileSync('test-results/boleta-qa.pdf',Buffer.from(await pdf.arrayBuffer()));
  assert.equal((await fetch(base+'/boletas/'+invoice.portalToken)).status,200);assert.equal((await fetch(base+'/boletas/not-a-real-token')).status,404);
  const slots=await request('/api/slots');await request('/api/appointments',{claimId:created.claim.id,start:slots.slots[0].start},201);
  const result=await request('/api/assistant',{sender:state.units[0].phone,channel:'whatsapp',text:'Quiero ver mi saldo',forceDemo:true});assert.equal(result.mode,'demo');
  console.log('HTTP: autenticación, permisos, reclamo → autorización, pagos → cierre → emisión, PDF, portal, agenda y asistente verificados.');

  const runtimeRequire=createRequire(`${process.env.HOME}/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/package.json`);
  let playwright;
  try { playwright=createRequire(import.meta.url)('playwright'); }
  catch { playwright=runtimeRequire('playwright'); }
  const {chromium}=playwright;
  const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser=await chromium.launch({headless:true,executablePath:existsSync(chrome)?chrome:undefined});
  const context=await browser.newContext({viewport:{width:1440,height:1050}});
  const page=await context.newPage();const errors=[];page.on('pageerror',err=>errors.push(err.message));
  await page.goto(base);await page.locator('input[name="token"]').fill('verify-only-token');await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await page.getByRole('heading',{name:'Tu oficina, en orden.'}).waitFor();
  await page.screenshot({path:'test-results/panel-desktop.png',fullPage:true});
  await page.locator('[data-action="new-claim"]').first().click();await page.locator('input[name="title"]').fill('Reclamo desde el navegador');await page.locator('textarea[name="text"]').fill('El ascensor quedó detenido en planta baja.');await page.getByRole('button',{name:'Crear reclamo',exact:true}).click();await page.locator('#modal').waitFor({state:'hidden'});
  await page.locator('[data-page="claims"]').first().click();await page.getByText('Reclamo desde el navegador',{exact:true}).waitFor();
  const claimRow = page.locator('tr').filter({ hasText: 'Reclamo desde el navegador' });
  const browserClaim = (await request('/api/state')).claims.find(c => c.title === 'Reclamo desde el navegador');
  await claimRow.getByRole('button').click();
  await page.getByRole('button', { name: 'Solicitar contacto a proveedor', exact: true }).click();
  await page.getByRole('heading', { name: 'Solicitar autorización', exact: true }).waitFor();
  assert.equal((await request('/api/state')).claims.find(c => c.id === browserClaim.id).status, 'nuevo', 'Abrir la solicitud no debe guardar el formulario anterior');
  await page.getByRole('button', { name: 'Crear solicitud', exact: true }).click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  await claimRow.getByText('Espera autorización', { exact: true }).waitFor();
  assert.equal((await request('/api/state')).claims.find(c => c.id === browserClaim.id).status, 'pendiente_autorizacion');
  const pendingApproval = (await request('/api/state')).approvals.find(a => a.claimId === browserClaim.id);
  // Reproduce a manually changed claim with an outstanding approval.
  await claimRow.getByRole('button').click();
  await page.locator('select[name="status"]').selectOption('nuevo');
  await page.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  await claimRow.getByText('Nuevo', { exact: true }).waitFor();
  await claimRow.getByRole('button').click();
  await page.getByRole('button', { name: 'Solicitar contacto a proveedor', exact: true }).click();
  await page.getByRole('button', { name: 'Crear solicitud', exact: true }).click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  await claimRow.getByText('Espera autorización', { exact: true }).waitFor();
  assert.equal((await request('/api/state')).approvals.filter(a => a.claimId === browserClaim.id).length, 1);
  await request('/api/approvals/decide', { id: pendingApproval.id, decision: 'approve' });
  await page.reload();
  await page.locator('[data-page="claims"]').first().click();
  await claimRow.getByText('En atención', { exact: true }).waitFor();
  await claimRow.getByRole('button').click();
  await page.getByRole('button', { name: 'Solicitar contacto a proveedor', exact: true }).click();
  await page.getByRole('button', { name: 'Crear solicitud', exact: true }).click();
  await page.locator('#modal').waitFor({ state: 'hidden' });
  await claimRow.getByText('En atención', { exact: true }).waitFor();
  assert.equal(await page.locator('#toast').textContent(), 'Este contacto ya estaba autorizado. Se conserva el estado del reclamo.');
  console.log('Navegador: solicitar contacto → crear solicitud → estado visible Espera autorización.');
  await page.locator('[data-action="assistant-open"]').click();await page.locator('#chat-input').fill('Quiero ver mi saldo');await page.locator('#chat-form').getByRole('button',{name:'Enviar mensaje'}).click();await page.locator('.bubble').filter({hasText:'La cuenta de 3001'}).waitFor();
  await page.locator('[data-action="assistant-close"]').click();
  await page.locator('[data-action="assistant-open"]').click();
  await page.locator('#persona').selectOption('client:4002');
  await page.locator('#chat-input').fill('Hay una inundación en el baño de mi departamento');
  await page.locator('#chat-form').getByRole('button',{name:'Enviar mensaje'}).click();
  const openClaim=page.locator('[data-action="assistant-claim"]');
  await openClaim.waitFor();
  const chatClaim=(await request('/api/state')).claims.find(c=>c.unitId==='4002');
  await openClaim.click();
  await page.getByRole('heading',{name:chatClaim.id,exact:true}).waitFor();
  assert.equal(await page.locator('#building-select').inputValue(),'40','Abrir desde el chat debe mostrar el consorcio correspondiente');
  await page.getByRole('button',{name:'Cerrar',exact:true}).click();
  await page.locator('[data-action="assistant-close"]').click();
  console.log('Navegador: chat → reclamo real → Ver reclamo → consorcio correcto.');
  for(const section of ['approvals','payments','units','expenses','agenda','settings']){await page.locator(`[data-page="${section}"]`).first().click();await page.locator('#page-content h1').waitFor();}
  await page.locator('[data-page="home"]').first().click();await page.setViewportSize({width:390,height:844});await page.screenshot({path:'test-results/panel-mobile.png',fullPage:true});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'La vista móvil tiene desborde horizontal');
  assert.deepEqual(errors,[]);console.log('Navegador: login, formulario → API → registro visible, chat, navegación y vista móvil verificados sin errores de JavaScript.');
} finally {
  if(browser)await browser.close();child.kill('SIGTERM');await once(child,'exit').catch(()=>{});rmSync(folder,{recursive:true,force:true});
}
