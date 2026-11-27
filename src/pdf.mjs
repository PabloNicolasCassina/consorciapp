import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { money } from './money.mjs';

export async function invoicePDF(s, invoiceId) {
  const inv = s.invoices.find(x => x.id === invoiceId); if (!inv) throw new Error('Boleta inexistente');
  const unit = s.units.find(x => x.id === inv.unitId); const building = s.buildings.find(x => x.id === inv.buildingId);
  const doc = await PDFDocument.create(); const page = doc.addPage([595.28, 841.89]);
  const normal = await doc.embedFont(StandardFonts.Helvetica); const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const green = rgb(.12,.27,.22); const gray = rgb(.40,.43,.42);
  const clean = value => String(value).replace(/[^\x20-\x7E\xA0-\xFF]/g, '-');
  function text(value, y, size = 11, font = normal, color = green, x = 48) { page.drawText(clean(value), { x, y, size, font, color }); }
  page.drawRectangle({x:0,y:700,width:596,height:142,color:green});
  text('CONSORCIO', 786, 13, bold, rgb(.8,.9,.84)); text(building.name, 749, 28, bold, rgb(1,1,1));
  text('LIQUIDACIÓN DE EXPENSAS', 663, 11, bold); text(`Período de gastos: ${inv.period}  |  Unidad: ${unit.id}`, 633, 13, bold);
  text(`${unit.name}  |  ${unit.owner}`, 610); text(building.address, 590, 10, normal, gray);
  const rows = [['Expensas del período', inv.currentCents], ['Saldo anterior (negativo = crédito)', inv.previousBalanceCents], ['Ajuste por identificador de unidad', inv.identificationAdjustment]];
  let y = 540;
  for (const [label, value] of rows) { text(label,y); text(money(value),y,12,bold,green,400); y-=35; }
  page.drawLine({start:{x:48,y:430},end:{x:547,y:430},thickness:1,color:rgb(.8,.84,.82)});
  text(`Primer vencimiento: ${inv.due1}`, 400, 12, bold); text(money(inv.totalCents), 368, 28, bold);
  text(`Segundo vencimiento: ${inv.due2}`, 323, 12, bold); text(money(inv.secondCents), 296, 20, bold);
  text(`Recargo para pago total después del primer vencimiento: ${money(inv.surchargeCents)}`, 267, 10, normal, gray);
  text('DATOS PARA TRANSFERIR', 220, 11, bold); text(`Destino del consorcio: ${building.bankAlias}`,195);
  text(`Referencia informada para la unidad: ${unit.transferAlias}`, 176, 10);
  text('Verificá el destino antes de transferir. Conservá los centavos del importe.', 151, 10, normal, gray);
  text('Los pagos parciales se registran en cuenta corriente y dejan un saldo pendiente.', 133, 10, normal, gray);
  text(`Comprobante: ${inv.id}`,90,9,normal,gray); text('VERSIÓN DE PRUEBA - DATOS FICTICIOS',65,10,bold,gray);
  return Buffer.from(await doc.save());
}
