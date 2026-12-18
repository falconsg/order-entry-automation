/** Draws a made-up purchase order as a real, one-page PDF. */
import { Buffer } from 'node:buffer';

export interface PdfOrder {
  buyer: string;
  address: string;
  poNumber: string;
  date: string;
  deliverBy?: string;
  shipTo: string;
  notes?: string;
  rows: [sku: string, description: string, quantity: string, unit: string, price: string, total: string][];
  total: string;
}

const COLUMNS = [50, 165, 360, 405, 455, 515];

export function purchaseOrderPdf(order: PdfOrder): Uint8Array {
  const parts: string[] = [];
  const text = (x: number, y: number, size: number, value: string, bold = false) =>
    parts.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${value.replace(/[\\()]/g, '\\$&')}) Tj ET`);
  const rule = (y: number) => parts.push(`0.75 G 50 ${y} m 562 ${y} l S`);

  text(50, 735, 18, order.buyer, true);
  text(50, 717, 10, order.address);
  text(400, 735, 14, 'PURCHASE ORDER', true);
  text(400, 712, 10, `PO number: ${order.poNumber}`);
  text(400, 697, 10, `Date: ${order.date}`);
  if (order.deliverBy) text(400, 682, 10, `Deliver by: ${order.deliverBy}`);
  text(50, 660, 10, `Ship to: ${order.shipTo}`);
  let y = 620;
  ['Item no.', 'Description', 'Qty', 'Unit', 'Price', 'Total'].forEach((cell, i) => text(COLUMNS[i], y, 10, cell, true));
  rule(y - 8);
  for (const row of order.rows) {
    y -= 24;
    row.forEach((cell, i) => text(COLUMNS[i], y, 10, cell));
    rule(y - 8);
  }
  text(455, y - 32, 11, `Total: ${order.total}`, true);
  if (order.notes) text(50, y - 70, 10, `Notes: ${order.notes}`);

  const content = parts.join('\n');
  const font = (name: string) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} >>`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    font('Helvetica'),
    font('Helvetica-Bold'),
  ];
  let file = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const at = file.length;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const start = file.length;
  file += `xref\n0 7\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`;
  file += `trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(file, 'latin1'));
}

/** The text of a PDF made above, one line per row, with " | " between cells. */
export function pdfRows(bytes: Uint8Array): string[] {
  const rows = new Map<string, string[]>();
  for (const [, y, value] of Buffer.from(bytes).toString('latin1').matchAll(/1 0 0 1 \d+ (\d+) Tm \(((?:\\.|[^\\)])*)\) Tj/g)) {
    rows.set(y, [...(rows.get(y) ?? []), value.replace(/\\(.)/g, '$1')]);
  }
  return [...rows.values()].map((cells) => cells.join(' | '));
}
