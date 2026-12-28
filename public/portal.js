const app = document.getElementById('app');
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const money = cents => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format((cents || 0) / 100);
// A plain YYYY-MM-DD parses as UTC midnight, which is still the previous day in Argentina.
const day = value => value ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00Z` : value).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Cordoba', day: '2-digit', month: 'short' }) : '';
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Cordoba', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const statusNames = {
  nuevo: 'Nuevo', en_atencion: 'En atención', pendiente_autorizacion: 'Espera autorización',
  esperando_cliente: 'Espera al cliente', resuelto: 'Resuelto', pending_review: 'Pendiente de revisión', reviewed: 'Revisado por la administración',
};
let data = null;
let message = { type: '', text: '' };

async function request(path, body) {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401 && path !== '/api/portal/login') { data = null; renderLogin(); throw new Error(payload.error || 'Sesión vencida'); }
  if (!response.ok) throw new Error(payload.error || 'No se pudo completar la operación');
  return payload;
}

function notice() {
  if (!message.text) return '';
  return `<p class="${message.type === 'ok' ? 'ok' : 'error'}">${esc(message.text)}</p>`;
}

function expenseRow(invoice) {
  const { groups, totalCents } = invoice.expenses;
  if (!groups.length) return '';
  const share = invoice.shareBps === null ? '' : ` (${(invoice.shareBps / 100).toLocaleString('es-AR')}%)`;
  return `<tr class="detail"><td colspan="4"><details><summary>En qué se gastó</summary>
    ${groups.map(group => `<div class="group"><p class="line"><strong>${esc(group.label)}</strong><strong>${money(group.totalCents)}</strong></p>
      ${group.items.map(item => `<p class="line"><span>${esc(item.description)}${item.supplier || item.receipt ? `<br><small>${esc([item.supplier, item.receipt].filter(Boolean).join(' · '))}</small>` : ''}</span><span>${money(item.amountCents)}</span></p>`).join('')}</div>`).join('')}
    <p class="line total"><strong>Total del consorcio</strong><strong>${money(totalCents)}</strong></p>
    <p class="line"><span>Tu participación${share}</span><strong>${money(invoice.currentCents)}</strong></p>
  </details></td></tr>`;
}

function renderLogin() {
  app.innerHTML = `
    <div class="top"><div><p class="eyebrow">Portal del vecino</p><h1>Entrá a tu unidad</h1><p>Entrá con tu PIN. La primera vez, o si lo olvidaste, usá el código de alta que te dio la administración.</p></div></div>
    ${notice()}
    <form class="card" id="login">
      <label>Código de unidad<input name="unitId" inputmode="numeric" placeholder="3001" required></label>
      <label>PIN de 6 dígitos<input name="pin" inputmode="numeric" autocomplete="current-password" pattern="[0-9]{6}" maxlength="6" placeholder="••••••" required></label>
      <label>Código de alta (opcional)<input name="code" autocapitalize="characters" autocomplete="one-time-code" placeholder="ABCD2EFG34"></label>
      <div class="actions"><button type="submit">Ingresar</button></div>
      <p class="note">El código de alta lo usás solo la primera vez o si olvidaste el PIN: en ese mismo paso elegís uno nuevo. La sesión dura 30 días en este dispositivo.</p>
    </form>`;
  document.getElementById('login').onsubmit = async event => {
    event.preventDefault();
    const form = new FormData(event.target);
    const button = event.target.querySelector('button');
    button.disabled = true;
    try {
      const code = String(form.get('code') || '').trim();
      await request('/api/portal/login', { unitId: String(form.get('unitId')).trim(), pin: String(form.get('pin')), ...(code ? { code } : {}) });
      message = { type: 'ok', text: '' };
      await load();
    } catch (error) {
      message = { type: 'error', text: error.message };
      renderLogin();
    }
  };
}

function renderDashboard() {
  const { unit, balance, entries, invoices, claims, notices } = data;
  app.innerHTML = `
    <div class="top">
      <div>
        <p class="eyebrow">Portal del vecino</p>
        <h1>${esc(unit.name)} · Unidad ${esc(unit.id)}</h1>
        <p>${esc(unit.building.name)}${unit.building.address ? ' · ' + esc(unit.building.address) : ''}</p>
      </div>
      <button class="ghost" id="logout">Salir</button>
    </div>
    ${notice()}
    <section class="card">
      <h2>Saldo de tu cuenta</h2>
      <div class="balance">${money(balance)}<small>${balance > 0 ? 'Cargos pendientes de pago' : balance < 0 ? 'Saldo a favor' : 'Sin saldo pendiente'}</small></div>
      <p class="note">Los pagos se acreditan cuando la administración los identifica en el extracto bancario.</p>
    </section>
    <section class="card">
      <h2>Boletas</h2>
      ${invoices.length ? `<table><thead><tr><th>Período</th><th class="num">1.er vencimiento</th><th class="num">2.º vencimiento</th><th></th></tr></thead><tbody>
        ${invoices.map(invoice => `<tr><td>${esc(invoice.period)}<br><span class="note">vence ${esc(invoice.due1.split('-').reverse().join('/'))}</span></td><td class="num">${money(invoice.firstCents)}</td><td class="num">${money(invoice.secondCents)}</td><td class="num"><a href="${esc(invoice.pdfHref)}">PDF</a></td></tr>${expenseRow(invoice)}`).join('')}
      </tbody></table>` : '<p class="empty">Todavía no hay boletas emitidas.</p>'}
    </section>
    <section class="card">
      <h2>Movimientos</h2>
      ${entries.length ? `<table><thead><tr><th>Fecha</th><th>Concepto</th><th class="num">Importe</th></tr></thead><tbody>
        ${entries.slice().reverse().map(entry => `<tr><td>${esc(day(entry.date))}</td><td>${esc(entry.description)}</td><td class="num">${money(entry.amount)}</td></tr>`).join('')}
      </tbody></table>` : '<p class="empty">Sin movimientos registrados.</p>'}
    </section>
    <section class="card">
      <h2>Avisar un pago</h2>
      <p class="note">Contanos si transferiste. Queda como aviso para revisión: no acredita el pago por sí solo.</p>
      <form id="notice">
        <div class="row">
          <label>Importe en pesos<input name="amount" inputmode="decimal" placeholder="100.000,01" required></label>
          <label>Fecha de la transferencia<input name="date" type="date" value="${today()}" required></label>
        </div>
        <label>Referencia u operación<input name="reference" placeholder="Número de operación" maxlength="100"></label>
        <label>Nota para la administración<textarea name="note" maxlength="500" placeholder="Opcional"></textarea></label>
        <div class="actions"><button type="submit">Enviar aviso</button></div>
      </form>
      ${notices.length ? `<p class="note">Avisos enviados: ${notices.map(item => `${esc(day(item.date))} ${money(item.amount)} (${esc(statusNames[item.status] || item.status)})`).join(' · ')}</p>` : ''}
    </section>
    <section class="card">
      <h2>Tus reclamos</h2>
      ${claims.length ? `<table><thead><tr><th>Reclamo</th><th>Estado</th><th></th></tr></thead><tbody>
        ${claims.map(claim => `<tr><td>${esc(claim.title)}<br><span class="note">${esc(claim.id)} · ${esc(day(claim.createdAt))}</span></td><td><span class="badge ${claim.status === 'resuelto' ? '' : 'warn'}">${esc(statusNames[claim.status] || claim.status)}</span></td></tr>`).join('')}
      </tbody></table>` : '<p class="empty">No tenés reclamos registrados.</p>'}
      <form id="claim">
        <label>Contanos qué pasa<input name="title" maxlength="90" placeholder="Ej. Pérdida de agua en el baño" required></label>
        <label>Detalle<textarea name="text" minlength="8" maxlength="10000" placeholder="Qué pasó, dónde y desde cuándo" required></textarea></label>
        <div class="actions"><button type="submit">Registrar reclamo</button></div>
        <p class="note">Los casos urgentes requieren atención de la oficina; no esperes una respuesta automática ante un riesgo.</p>
      </form>
    </section>`;

  document.getElementById('logout').onclick = async () => {
    try { await request('/api/portal/logout', {}); } catch {}
    data = null; message = { type: 'ok', text: 'Sesión cerrada.' }; renderLogin();
  };
  document.getElementById('notice').onsubmit = async event => {
    event.preventDefault();
    const form = new FormData(event.target);
    const button = event.target.querySelector('button');
    button.disabled = true;
    try {
      const result = await request('/api/portal/notices', { amount: String(form.get('amount')), date: String(form.get('date')), reference: String(form.get('reference')), note: String(form.get('note')) });
      message = { type: 'ok', text: `Aviso registrado por ${money(result.amount)}. Queda pendiente de revisión.` };
      await load();
    } catch (error) {
      message = { type: 'error', text: error.message };
      await load();
    }
  };
  document.getElementById('claim').onsubmit = async event => {
    event.preventDefault();
    const form = new FormData(event.target);
    const button = event.target.querySelector('button');
    button.disabled = true;
    try {
      const result = await request('/api/portal/claims', { title: String(form.get('title')), text: String(form.get('text')) });
      message = { type: 'ok', text: `Reclamo ${result.id} registrado. La oficina lo va a revisar.` };
      await load();
    } catch (error) {
      message = { type: 'error', text: error.message };
      await load();
    }
  };
}

async function load() {
  try {
    data = await request('/api/portal');
    renderDashboard();
  } catch (error) {
    if (!data) renderLogin();
    else { message = { type: 'error', text: error.message }; renderDashboard(); }
  }
}

load();
