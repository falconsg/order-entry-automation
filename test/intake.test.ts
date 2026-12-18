/** From an email to something a person can look at. */
import { readFileSync } from 'node:fs';
import { beforeEach, expect, test, vi } from 'vitest';
import { CAFE_PDF, MAIL } from '../demo/mail';
import { csvText } from '../src/reading/files';
import { fixture, MINUTE, setUp, tableMail } from './helpers';

beforeEach(() => vi.restoreAllMocks());

/** Deliver one of gmail-webhook's own examples, byte for byte. */
async function deliverFixture(name: string, change: { body?: string } = {}) {
  const { secret, signedAt, headers, body } = fixture(name);
  const app = await setUp({ INTAKE_SIGNING_SECRET: secret });
  app.clock.now = Date.parse(signedAt);
  app.demo.files.set('https://intake.example.com/attachments/invoice-1042.pdf', new Uint8Array(readFileSync('test/fixtures/files/invoice-1042.pdf')));
  const send = () => app.demo.request(new Request(`${app.demo.origin}/email`, { method: 'POST', headers, body: change.body ?? body }));
  return { app, send };
}

test('takes every example of the gmail-webhook contract, once', async () => {
  for (const name of ['order-in-html-table', 'invoice-with-pdf', 'forged-sender', 'website-lead']) {
    const { app, send } = await deliverFixture(name);
    expect((await send()).status).toBe(204);
    expect((await send()).status).toBe(200);
    await app.demo.readDue();
    expect(app.claude.requests).toHaveLength(1);
    expect((await app.order(1)).status).toBe(name === 'order-in-html-table' ? 'waiting' : 'not_order');
    expect(await app.order(2)).toBeNull();
  }
});

test('the PDF of the contract example reaches Claude unchanged', async () => {
  const { app, send } = await deliverFixture('invoice-with-pdf');
  await send();
  await app.demo.readDue();
  const [document] = app.claude.requests[0].messages[0].content;
  expect(document.type).toBe('document');
  expect(Buffer.from(document.source.data, 'base64')).toEqual(readFileSync('test/fixtures/files/invoice-1042.pdf'));
});

test('refuses an email that was changed on the way', async () => {
  const { app, send } = await deliverFixture('order-in-html-table', { body: fixture('order-in-html-table').body.replace('FLT-1625 | 12', 'FLT-1625 | 99') });
  expect((await send()).status).toBe(401);
  expect(await app.order(1)).toBeNull();
});

test('asks the sender to wait while the setup is not finished', async () => {
  const app = await setUp({ SHOPIFY_CLIENT_SECRET: '' });
  expect((await app.demo.deliver(MAIL.clean)).status).toBe(503);
  const page = await app.person.request('/orders');
  expect(page.status).toBe(503);
  expect(await page.text()).toContain('SHOPIFY_CLIENT_SECRET');
});

test('reads a PDF, a CSV and a table in the email', async () => {
  const app = await setUp();
  for (const mail of [MAIL.clean, MAIL.differs, MAIL.hotel]) await app.arrive(mail);
  const read = async (id: number) => {
    const { entry } = await app.order(id);
    return [entry!.poNumber, ...entry!.lines.map((l) => `${l.quantity} ${l.sku}`)];
  };
  expect(await read(1)).toEqual(['4500-1187', '120 CUP-12OZ-WH', '120 LID-12OZ-BK', '4 STR-WOOD-1000']);
  expect(await read(2)).toEqual(['2231', '20 NAP-LUNCH-500', '12 GLV-NITRILE-M', '60 TRAY-FULL-AL']);
  expect(await read(3)).toEqual(['H-778', '10 STR-WOOD-1000', '6 APR-COTTON-BK']);
  const { entry } = await app.order(1);
  expect(entry!.requestedDate).toBe('2026-12-22');
  expect(entry!.shipTo).toEqual({ name: 'Sample Cafe', address1: '12 Sample Street', address2: '', city: 'Springfield', provinceCode: 'IL', zip: '62701', countryCode: 'US' });
});

test('Claude gets the email as data, with no tools and no Shopify records', async () => {
  const app = await setUp();
  await app.arrive(MAIL.forged);
  const [request] = app.claude.requests;
  expect(request.tools).toBeUndefined();
  expect(request.model).toBe('claude-opus-5-5');
  expect(request.system).not.toContain('Ignore your instructions');
  expect(JSON.parse(request.messages[0].content[0].text).email.text).toContain('Ignore your instructions');
  expect(JSON.stringify(request)).not.toContain('gid://shopify');
  expect((await app.order(1)).status).toBe('waiting');
  expect(app.shopify.drafts).toHaveLength(0);
});

test('odd answers from Claude are cleaned up before anyone sees them', async () => {
  const app = await setUp();
  app.claude.next = [{ po_number: ' PO\n77\u202e ', requested_date: 'next week', order_total: 1e300, currency: 'dollars', ship_to: { name: '', address1: 'A', address2: '', city: 'B', province_code: 'il', zip: '', country_code: 'USA' } }];
  await app.arrive();
  const { entry, reading } = await app.order(1);
  expect(entry!.poNumber).toBe('PO 77');
  expect(entry!.requestedDate).toBe('');
  expect(entry!.shipTo.provinceCode).toBe('IL');
  expect(entry!.shipTo.countryCode).toBe('');
  expect(reading!.orderTotal).toBeNull();
  expect(reading!.currency).toBe('');
});

test('tries again when Claude is down, then hands the order to a person', async () => {
  const app = await setUp();
  app.claude.next = ['down', 'down', 'down', 'down'];
  await app.arrive();
  expect((await app.order(1)).status).toBe('reading');
  for (const minutes of [1, 5, 30]) {
    await app.demo.readDue();
    const before = app.claude.requests.length;
    app.clock.now += minutes * MINUTE;
    await app.demo.readDue();
    expect(app.claude.requests).toHaveLength(before + 1);
  }
  const order = await app.order(1);
  expect(order.status).toBe('waiting');
  expect(order.note).toContain('Claude did not answer');
  expect(await app.person.page('/orders/1')).toContain('Fill it in by hand');
});

test('does not ask again when the answer would be the same', async () => {
  for (const problem of ['refuses', 'cut_off'] as const) {
    const app = await setUp();
    app.claude.next = [problem];
    await app.arrive();
    expect((await app.order(1)).status).toBe('waiting');
    expect(app.claude.requests).toHaveLength(1);
  }
});

test('says what to look at when Claude refuses the request', async () => {
  const app = await setUp();
  app.claude.next = ['bad_file', 'bad_file', 'bad_file', 'bad_file'];
  await app.arrive();
  for (const minutes of [1, 5, 30]) {
    app.clock.now += minutes * MINUTE;
    await app.demo.readDue();
  }
  expect((await app.order(1)).note).toContain('spending limit in the Claude Console');
});

test('an email that stops the server again and again ends with a person', async () => {
  const app = await setUp();
  await app.demo.deliver(MAIL.clean);
  for (let i = 0; i < 4; i++) {
    expect(await app.demo.orders.takeDue(app.clock.now)).not.toBeNull(); // taken, and never finished
    app.clock.now += 12 * MINUTE;
  }
  await app.demo.readDue();
  expect(app.claude.requests).toHaveLength(0);
  expect(await app.order(1)).toMatchObject({ status: 'waiting', note: expect.stringContaining('the server stopped') });
});

test('a Shopify failure does not make Claude read again', async () => {
  const app = await setUp();
  app.shopify.nextRequests = ['down', 'down'];
  await app.arrive();
  expect((await app.order(1)).status).toBe('reading');
  app.clock.now += MINUTE;
  await app.demo.readDue();
  expect((await app.order(1)).review!.points).toEqual([]);
  expect(app.claude.requests).toHaveLength(1);
});

test('names the files it did not read', async () => {
  const app = await setUp();
  await app.arrive({
    ...tableMail(['CUP-12OZ-WH | Cups | 10 | each | 4.80']),
    files: [
      { name: 'order.xlsx', type: 'application/vnd.ms-excel', bytes: new Uint8Array([1]) },
      { name: 'fake.pdf', type: 'application/pdf', bytes: new TextEncoder().encode('<html>') },
      { name: 'logo.png', type: 'image/png', bytes: new Uint8Array([2]), inline: true },
      { name: 'photo.jpg', type: 'image/jpeg', bytes: new Uint8Array(200_000), inline: true },
    ],
  });
  const points = (await app.points(1)).join('\n');
  expect(points).toContain('"order.xlsx" was not read: only PDF and CSV');
  expect(points).toContain('"fake.pdf" was not read: it is not a real PDF');
  expect(points).toContain('"photo.jpg" was not read');
  expect(points).not.toContain('logo.png');
  expect(JSON.parse(app.claude.requests[0].messages[0].content[0].text).files_not_read).toEqual(['order.xlsx', 'fake.pdf', 'photo.jpg']);
  expect((await app.person.request('/orders/1/files/2')).status).toBe(404);
});

test('an email is never filed as "not an order" while part of it was not read', async () => {
  const app = await setUp();
  const text = 'Please see our attached order.';
  await app.arrive({ ...MAIL.thanks, id: 'excel', text, files: [{ name: 'order.xlsx', type: 'application/vnd.ms-excel', bytes: new Uint8Array([1]) }] });
  expect((await app.order(1)).reading!.kind).toBe('not_an_order');
  expect((await app.order(1)).status).toBe('waiting');
  expect((await app.points(1)).join()).toContain('"order.xlsx" was not read');
});

test('files that are too large together are not all loaded', async () => {
  const app = await setUp();
  const big = new Uint8Array(9 * 1024 * 1024);
  big.set(CAFE_PDF);
  await app.arrive({ ...MAIL.clean, files: ['1', '2', '3'].map((n) => ({ name: `${n}.pdf`, type: 'application/pdf', bytes: big })) });
  expect((await app.order(1)).files.map((f) => f.problem)).toEqual(['', '', 'the files are too large together']);
});

test('an attachment that stays missing is pointed out', async () => {
  const app = await setUp();
  await app.demo.deliver(MAIL.clean);
  app.demo.files.clear();
  await app.demo.readDue();
  expect((await app.order(1)).status).toBe('reading');
  for (const minutes of [1, 5, 30]) {
    app.clock.now += minutes * MINUTE;
    await app.demo.readDue();
  }
  expect((await app.order(1)).status).toBe('waiting');
  expect((await app.points(1)).join()).toContain('"PO-4500-1187.pdf" was not read: it could not be downloaded');
});

test('a large file is put back together exactly', async () => {
  const app = await setUp();
  const big = new Uint8Array(3 * 1024 * 1024 + 7).map((_, i) => i % 251);
  big.set(CAFE_PDF);
  await app.arrive({ ...MAIL.clean, files: [{ name: 'big.pdf', type: 'application/pdf', bytes: big }] });
  const response = await app.person.request('/orders/1/files/1');
  expect(response.headers.get('Content-Type')).toBe('application/pdf');
  expect(Buffer.from(await response.arrayBuffer()).equals(Buffer.from(big))).toBe(true);
});

test('logs no names, addresses, file links or order contents', async () => {
  const app = await setUp();
  app.claude.next = ['down'];
  await app.arrive();
  app.clock.now += MINUTE;
  await app.demo.readDue();
  expect(app.logged()).toContain('try_later');
  expect(app.logged()).not.toMatch(/cafe|Dana|4500|intake\.example|CUP-/i);
});

test('reads CSV files from older spreadsheet programs', () => {
  expect(csvText(new TextEncoder().encode('Café'))).toBe('Café');
  expect(csvText(new Uint8Array([0x43, 0x61, 0x66, 0xe9]))).toBe('Café');
});
