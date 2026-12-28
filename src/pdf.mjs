import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { money } from './money.mjs';
import { expenseDetail } from './expenses.mjs';

const LEFT = 48, RIGHT = 547, BOTTOM = 70;
const COLORS = { green: rgb(.12,.27,.22), gray: rgb(.40,.43,.42), mint: rgb(.8,.9,.84), white: rgb(1,1,1) };
export const dayMonthYear = value => String(value).split('-').reverse().join('/');

// Invoices issued before the setting existed keep the test legend they were issued with.
export const isTestInvoice = inv => inv.testMark !== false;

function wrap(value, limit) {
  const lines = []; let line = '';
  for (const word of String(value).split(/\s+/).flatMap(w => w.match(new RegExp(`.{1,${limit}}`, 'gu')) || [])) {
    if (line && line.length + word.length + 1 > limit) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
}

// Text layout, one array per page. Kept apart from drawing so tests can read the content.
export function invoiceLines(s, invoiceId) {
  const inv = s.invoices.find(x => x.id === invoiceId); if (!inv) throw new Error('Boleta inexistente');
  const unit = s.units.find(x => x.id === inv.unitId); const building = s.buildings.find(x => x.id === inv.buildingId);
  const detail = expenseDetail(s, inv.buildingId, inv.period);
  const share = Number.isInteger(inv.shareBps) ? `${(inv.shareBps / 100).toLocaleString('es-AR', { minimumFractionDigits: 2 })}%` : '';
  const pages = []; let page;
  const newPage = () => pages.push(page = []);
  const text = (value, y, size = 11, style = {}) => page.push({ value, y, size, x: LEFT, color: 'green', ...style });
  const bold = { bold: true }, gray = { color: 'gray' }, amount = { bold: true, right: true };

  newPage();
  text('CONSORCIO', 786, 13, { bold: true, color: 'mint' }); text(building.name, 749, 28, { bold: true, color: 'white' });
  text('LIQUIDACIÓN DE EXPENSAS', 663, 11, bold); text(`Período de gastos: ${inv.period}  |  Unidad: ${unit.id}`, 633, 13, bold);
  text(`${unit.name}  |  ${unit.owner}`, 610); text(building.address, 590, 10, gray);
  const rows = [
    ...(detail.groups.length ? [['Gastos totales del consorcio (detalle en la página siguiente)', detail.totalCents]] : []),
    [share ? `Expensas del período · participación de la unidad ${share}` : 'Expensas del período', inv.currentCents],
    ['Saldo anterior (negativo = crédito)', inv.previousBalanceCents],
    ['Ajuste por identificador de unidad', inv.identificationAdjustment],
  ];
  rows.forEach(([label, value], i) => { text(label, 550 - i * 30); text(money(value), 550 - i * 30, 12, amount); });
  text(`Primer vencimiento: ${dayMonthYear(inv.due1)}`, 400, 12, bold); text(money(inv.totalCents), 368, 28, bold);
  text(`Segundo vencimiento: ${dayMonthYear(inv.due2)}`, 323, 12, bold); text(money(inv.secondCents), 296, 20, bold);
  text(`Recargo para pago total después del primer vencimiento: ${money(inv.surchargeCents)}`, 267, 10, gray);
  text('DATOS PARA TRANSFERIR', 220, 11, bold); text(`Destino del consorcio: ${building.bankAlias}`, 195);
  text(`Referencia informada para la unidad: ${unit.transferAlias}`, 176, 10);
  text('Verificá el destino antes de transferir. Conservá los centavos del importe.', 151, 10, gray);
  text('Los pagos parciales se registran en cuenta corriente y dejan un saldo pendiente.', 133, 10, gray);

  if (detail.groups.length) {
    let y;
    const detailPage = () => {
      newPage();
      text('DETALLE DE GASTOS', 786, 13, { bold: true, color: 'mint' });
      text(building.name, 755, 22, { bold: true, color: 'white' });
      text(`Período ${inv.period}  |  Unidad ${unit.id}`, 727, 11, { color: 'white' });
      y = 670;
    };
    const reserve = height => { if (y - height < BOTTOM) { detailPage(); return true; } return false; };
    detailPage();
    for (const group of detail.groups) {
      const heading = continued => {
        text(continued ? `${group.label} (continuación)` : group.label, y, 12, bold);
        if (!continued) text(money(group.totalCents), y, 12, amount);
        y -= 21;
      };
      group.items.forEach((item, i) => {
        const main = wrap(item.description, 62), extra = wrap([item.supplier, item.receipt].filter(Boolean).join(' · '), 75);
        const height = main.length * 14 + extra.length * 12 + 7;
        // The heading never stays alone at the bottom of a page.
        const moved = reserve(height + (i ? 0 : 21));
        if (!i || moved) heading(i > 0);
        text(money(item.amountCents), y, 10, { right: true });
        for (const line of main) { text(line, y, 10); y -= 14; }
        for (const line of extra) { text(line, y, 9, gray); y -= 12; }
        y -= 7;
      });
      y -= 10;
    }
    reserve(45);
    text('Total de gastos del consorcio', y, 12, bold); text(money(detail.totalCents), y, 12, amount); y -= 22;
    text(share ? `Participación de la unidad ${unit.id} (${share})` : `Expensas de la unidad ${unit.id}`, y); text(money(inv.currentCents), y, 12, amount);
  }

  pages.forEach((_, i) => {
    page = pages[i];
    text(`Comprobante: ${inv.id}${pages.length > 1 ? `  |  Página ${i + 1} de ${pages.length}` : ''}`, i ? 48 : 90, 9, gray);
    if (isTestInvoice(inv)) text('VERSIÓN DE PRUEBA - DATOS FICTICIOS', i ? 48 : 65, i ? 8 : 10, { bold: true, color: 'gray', right: i > 0 });
  });
  return pages;
}

export async function invoicePDF(s, invoiceId) {
  const doc = await PDFDocument.create();
  const normal = await doc.embedFont(StandardFonts.Helvetica); const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const clean = value => String(value).replace(/[^\x20-\x7E\xA0-\xFF]/g, '-');
  invoiceLines(s, invoiceId).forEach((lines, i) => {
    const page = doc.addPage([595.28, 841.89]);
    page.drawRectangle({ x: 0, y: 700, width: 596, height: 142, color: COLORS.green });
    if (!i) page.drawLine({ start: { x: LEFT, y: 430 }, end: { x: RIGHT, y: 430 }, thickness: 1, color: rgb(.8,.84,.82) });
    for (const line of lines) {
      const value = clean(line.value), font = line.bold ? bold : normal;
      // Unusually wide text shrinks instead of running over the amounts or off the page.
      const room = line.right ? 130 : lines.some(x => x.right && x.y === line.y) ? 365 : RIGHT - LEFT;
      const natural = font.widthOfTextAtSize(value, line.size);
      const size = Math.min(line.size, line.size * room / (natural || 1));
      page.drawText(value, { x: line.right ? RIGHT - font.widthOfTextAtSize(value, size) : line.x, y: line.y, size, font, color: COLORS[line.color] });
    }
  });
  return Buffer.from(await doc.save());
}
