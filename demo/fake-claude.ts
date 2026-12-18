/**
 * A stand-in for the Claude API. It answers the real request with the real response shape,
 * but it only understands the layout of this demo's own documents. So this shows how an
 * order moves through the app, and not how well Claude reads.
 */
import { Buffer } from 'node:buffer';
import type { Fetcher } from '../src/http';
import { pdfRows } from './pdf';

type Json = Record<string, any>;

export class FakeClaude {
  /** Every request that arrived, as sent. */
  readonly requests: Json[] = [];
  /** How to treat the next requests. An object replaces parts of the answer. */
  next: ('down' | 'refuses' | 'cut_off' | 'bad_file' | Json)[] = [];

  readonly fetch: Fetcher = async (input, init = {}) => {
    if (input !== 'https://api.anthropic.com/v1/messages') throw new Error(`Unexpected request in the demo: ${input}`);
    const headers = new Headers(init.headers);
    if (!headers.get('x-api-key') && !headers.get('authorization')) return this.error(401, 'authentication_error', 'invalid API key');
    const request = JSON.parse(String(init.body));
    this.requests.push(request);
    const behavior = this.next.shift();
    if (behavior === 'down') return this.error(529, 'overloaded_error', 'Overloaded');
    if (behavior === 'bad_file') return this.error(400, 'invalid_request_error', 'The PDF specified is password protected.');

    const content = request.messages[0].content as Json[];
    const { email, csv_files } = JSON.parse(content.at(-1)!.text);
    const files = [
      ...content.filter((block) => block.type === 'document').map((block) => pdfRows(Buffer.from(block.source.data, 'base64'))),
      ...csv_files.map((file: Json) => file.content.trim().split(/\r?\n/).map((row: string) => row.split(',').map((cell) => cell.trim()).join(' | '))),
    ];
    const form = { ...readRows(files[0] ?? email.text.split('\n'), `${email.subject}\n${email.text}`), ...(typeof behavior === 'object' ? behavior : {}) };
    const text = JSON.stringify(form);
    return Response.json({
      id: `msg_demo_${this.requests.length}`,
      type: 'message',
      role: 'assistant',
      model: request.model,
      content: behavior === 'refuses' ? [] : [{ type: 'text', text: behavior === 'cut_off' ? text.slice(0, 40) : text }],
      stop_reason: behavior === 'refuses' ? 'refusal' : behavior === 'cut_off' ? 'max_tokens' : 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 2400, output_tokens: 600 },
    });
  };

  private error(status: number, type: string, message: string): Response {
    return Response.json({ type: 'error', error: { type, message }, request_id: 'req_demo' }, { status });
  }
}

const COLUMN: [string, RegExp][] = [
  ['sku', /^(sku|item no\.?)$/i],
  ['description', /^(description|item)$/i],
  ['quantity', /^(qty|quantity)$/i],
  ['unit', /^unit$/i],
  ['unit_price', /^price$/i],
  ['line_total', /^total$/i],
];
const number = (cell: string | undefined) => (cell && /\d/.test(cell) ? Number(cell.replace(/[^\d.-]/g, '')) : null);

function readRows(rows: string[], email: string): Json {
  const cells = rows.map((row) => row.split(' | '));
  const head = cells.findIndex((row) => row.some((cell) => /^(qty|quantity)$/i.test(cell)));
  const columns = head < 0 ? [] : cells[head].map((cell) => COLUMN.find(([, pattern]) => pattern.test(cell))?.[0]);
  const lines = [];
  for (const row of head < 0 ? [] : cells.slice(head + 1)) {
    if (row.length < columns.length) break;
    const get = (name: string) => row[columns.indexOf(name)]?.trim();
    lines.push({
      sku: get('sku') ?? '',
      description: get('description') ?? '',
      quantity: number(get('quantity')),
      unit: get('unit') ?? '',
      unit_price: number(get('unit_price')),
      line_total: number(get('line_total')),
    });
  }
  const everything = `${rows.join('\n')}\n${email}`;
  const find = (pattern: RegExp) => pattern.exec(everything)?.[1].split(' | ')[0].trim() ?? '';
  const place = find(/ship to: (.+)/i).split(/,\s*/);
  const name = place.length > 2 && !/^\d/.test(place[0]) ? place.shift()! : '';
  const country = /^[A-Z]{2}$/.test(place.at(-1) ?? '') ? place.pop()! : '';
  const [, province = '', zip = ''] = /^([A-Z]{2}) (\d{5})$/.exec(place.at(-1) ?? '') ?? [];
  if (zip) place.pop();
  return {
    kind: lines.length ? (/\b(cancel|change) (our|my|the) order/i.test(email) ? 'change_or_cancel' : 'new_order') : 'not_an_order',
    summary: lines.length ? `An order with ${lines.length} line${lines.length === 1 ? '' : 's'}.` : 'A message without an order.',
    customer_name: head > 0 && /PURCHASE ORDER/.test(rows[0]) ? cells[0][0] : name || find(/^(.+ (?:Cafe|Bakery|Hotel))$/m),
    po_number: find(/PO number: (\S+)/i) || find(/\bPO ([\w-]*\d[\w-]*)/),
    requested_date: find(/deliver by:? (\d{4}-\d\d-\d\d)/i),
    ship_to: { name, address1: place[0] ?? '', address2: '', city: place[1] ?? '', province_code: province, zip, country_code: country },
    currency: '',
    order_total: number(find(/^(?:.* \| )?Total: (.+)$/m)),
    notes: find(/notes: (.+)/i),
    has_more_orders: false,
    lines,
  };
}
