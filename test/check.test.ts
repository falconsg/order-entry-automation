/** Matching products and customers, and what a person is told before approving. */
import { beforeEach, expect, test, vi } from 'vitest';
import { MAIL } from '../demo/mail';
import { poKey } from '../src/orders/po-number';
import { similar } from '../src/orders/similar';
import { setUp, tableMail } from './helpers';

beforeEach(() => vi.restoreAllMocks());

const CUPS = 'CUP-12OZ-WH | Paper cups | 10 | each | 4.80';

test('a clean order has nothing to check', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS]));
  expect(await app.points(1)).toEqual([]);
  expect((await app.order(1)).review).toMatchObject({ total: 48, sender: 'known', buyer: { name: 'Example Bakery' } });
});

// Products

test('only an exact SKU is a match', async () => {
  const app = await setUp();
  // Shopify's search would find the real product for every one of these.
  await app.arrive(tableMail(['cup-12oz-wh | Paper cups | 10 | each | 4.80', 'CUP-12OZ | Paper cups | 10 | each | 4.80', '12OZ-WH | Paper cups | 10 | each | 4.80']));
  const { review } = await app.order(1);
  for (const line of review!.lines) {
    expect(line.variant).toBeNull();
    expect(line.candidates[0].sku).toBe('CUP-12OZ-WH');
  }
  expect(review!.points.filter((p) => p.level === 'stop')).toHaveLength(3);
});

test('a SKU that is used twice is never picked by itself', async () => {
  const app = await setUp();
  app.shopify.variants.push({ ...app.shopify.variants[0], id: 'gid://shopify/ProductVariant/7999', name: 'Paper cups, old' });
  await app.arrive(tableMail([CUPS]));
  expect(await app.points(1)).toEqual(['stop 1: 2 products in Shopify have the SKU CUP-12OZ-WH. Pick the right one.']);
  const page = await app.person.press(1, 'save', { 'variant-1': 'gid://shopify/ProductVariant/7999' });
  expect(page).toContain('Paper cups, old');
  expect((await app.order(1)).review!.lines[0].variant!.id).toBe('gid://shopify/ProductVariant/7999');
});

test('a line without an item number only gets suggestions', async () => {
  const app = await setUp();
  await app.arrive(tableMail([' | Nitrile gloves medium | 10 | each | ', ' | Something else entirely | 1 | each | ']));
  const { review } = await app.order(1);
  expect(review!.lines[0].candidates[0].sku).toBe('GLV-NITR-M');
  expect(review!.lines[1].candidates).toEqual([]);
  expect((await app.points(1)).filter((p) => p.startsWith('stop'))).toEqual(['stop 1: There is no item number. Pick the product.', 'stop 2: There is no item number. Type the SKU.']);
});

test('a SKU can hold any character without changing the search', async () => {
  const app = await setUp();
  app.shopify.variants.push({ ...app.shopify.variants[0], id: 'gid://shopify/ProductVariant/7998', sku: 'A"B\\C OR sku:*' });
  await app.arrive(tableMail(['A"B\\C OR sku:* | Odd one | 1 | each | 4.80']));
  expect((await app.order(1)).review!.lines[0].variant!.id).toBe('gid://shopify/ProductVariant/7998');
});

// Quantities, prices and stock

test('points out odd quantities, sums, prices and stock', async () => {
  const app = await setUp();
  const text = [
    'SKU | Item | Quantity | Unit | Price | Total',
    'CUP-12OZ-WH | Cups | 600 | each | 4.80 | 2880.00',
    'LID-12OZ-BK | Lids | 12 | case | 3.10 | 37.20',
    'NAP-LUNCH-500 | Napkins | 2 | each | 11.25 | 225.00',
    'GLV-NITR-M | Gloves | 30 | each | 9.40 | 282.00',
    'GLV-NITR-M | Gloves | 20 | each | 9.99 | 199.80',
    'TRAY-FULL-AL | Trays | 2.5 | each | 1.35 | 3.38',
    'STR-WOOD-1000 | Stirrers |  | each | 7.90 | ',
    'PO number: B-1',
  ].join('\n');
  await app.arrive(tableMail([], { text }));
  const points = await app.points(1);
  expect(points).toEqual([
    'check: The ship-to address is missing or not complete.',
    'check 1: 600 is an unusually large quantity.',
    'check 2: The order counts in "case". Shopify counts single items of this product. Is 12 right?',
    'check 3: On the order, 2 x $11.25 does not make $225.00.',
    'check 5: The same product is on another line too.',
    'check 5: The order says $9.99, Shopify says $9.40.',
    "stop 6: The quantity 2.5 can't be ordered.",
    'stop 7: The quantity is missing.',
    'check 4: Only 35 in stock, 50 ordered.',
    'check 5: Only 35 in stock, 50 ordered.',
  ]);
});

test('a company gets its own prices, price breaks and quantity rules', async () => {
  const app = await setUp();
  const cafe = { from: MAIL.clean.from };
  await app.arrive(tableMail(['CUP-12OZ-WH | Cups | 20 | each | 4.50', 'CUP-12OZ-WH | Cups | 100 | each | 4.20', 'CUP-12OZ-WH | Cups | 5 | each | 4.50'], cafe));
  const { review } = await app.order(1);
  expect(review!.lines.map((l) => l.unitPrice)).toEqual([4.5, 4.2, 4.5]);
  const points = await app.points(1);
  expect(points).toContain("check 3: Shopify's minimum for this customer is 10.");
  expect(points).toContain('check 3: Shopify sells this in steps of 10.');
  expect(points.join()).not.toContain('The order says');
});

test('without B2B, nothing is asked about companies', async () => {
  const app = await setUp({ SHOPIFY_B2B: 'false' });
  await app.arrive(tableMail([CUPS], { from: MAIL.clean.from }));
  expect((await app.order(1)).review!.buyer).toMatchObject({ name: 'Dana Example', companyId: null });
  expect(app.shopify.operations).not.toContain('Companies');
});

test('prices in another currency are not compared or used', async () => {
  const app = await setUp();
  app.claude.next = [{ currency: 'EUR' }];
  await app.arrive(tableMail(['CUP-12OZ-WH | Cups | 10 | each | 4.10']));
  expect(await app.points(1)).toEqual(["check: The order is in EUR, but the store sells in USD. Prices can't be compared."]);
  expect((await app.order(1)).review!.lines[0].orderPrice).toBeNull();
});

test('points out a total that the lines do not reach', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS], { extra: 'Total: 148.00' }));
  expect((await app.points(1)).join()).toContain("total is $148.00, but its lines add up to $48.00");
});

// Customers

test('a name on the order never picks the customer', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS], { from: { name: 'Example Bakery', address: 'someone@else.example' } }));
  const { review } = await app.order(1);
  expect(review!.buyer).toBeNull();
  expect(review!.buyerOptions.map((b) => b.name)).toEqual(['Example Bakery']);
  expect(await app.points(1)).toEqual(['stop: Choose the customer.']);

  await app.person.press(1, 'save', { buyer: review!.buyerOptions[0].key });
  expect(await app.points(1)).toEqual(["check: The sender's address is not known in Shopify for Example Bakery."]);
});

test('a person can look the customer up by email address', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS], { from: { name: '', address: 'someone@else.example' } }));
  await app.person.press(1, 'save', { buyerEmail: 'DANA@cafe.example' });
  expect((await app.order(1)).review!.buyer!.name).toBe('Sample Cafe');
  expect((await app.points(1)).join()).toContain("sender's address is not known in Shopify for Sample Cafe");
  expect((await app.points(1)).join()).toContain('The order names "Example Bakery", but the customer here is Sample Cafe.');
});

test('a typed address that nobody has never falls back to the sender', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS]));
  await app.person.press(1, 'save', { buyerEmail: 'dana@caffe.example' });
  expect((await app.order(1)).review!.buyer).toBeNull();
  expect((await app.points(1))[0]).toContain('stop: No customer in Shopify has the email address dana@caffe.example.');
  await app.person.press(1, 'save', { buyerEmail: '' });
  expect((await app.order(1)).review!.buyer!.name).toBe('Example Bakery');
});

test('shows when the sender could not be verified, even if the address is known', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS], { isVerified: false }));
  expect((await app.points(1))[0]).toContain('The sender could not be verified');
  const page = await app.person.page('/orders/1');
  expect(page).toContain('Sender not verified');
  expect(page).toContain('Known for this customer');
});

// PO numbers

test('finds a PO number that was used before, however it is written', async () => {
  for (const [before, now] of [['PO-4400', '4400'], ['4400', 'PO#4400'], ['45-001', 'PO45-001'], ['PO 45-001', '45-001']]) {
    const app = await setUp();
    app.shopify.orders[0].poNumber = before;
    await app.arrive(tableMail(['CUP-12OZ-WH | Cups | 10 | each | 4.50'], { from: MAIL.clean.from, po: now }));
    expect((await app.points(1)).join()).toContain(`PO number ${now} was already used: order #1042 of 2026-11-20 in Shopify.`);
  }
});

test('a dash is not a PO number', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS], { id: 'one', po: '' }));
  await app.person.press(1, 'approve', { confirm: 'yes' });
  await app.arrive(tableMail([CUPS], { id: 'two', po: '-' }));
  expect(await app.points(2)).toEqual(['check: There is no PO number, so a repeat of this order would not be noticed.']);
});

test('the same PO number from another customer is not a repeat', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS], { po: 'PO-4400' }));
  expect(await app.points(1)).toEqual([]);
});

test('finds a draft order that was made by hand, and another email that waits', async () => {
  const app = await setUp();
  await app.shopify.fetch(`https://${app.demo.env.SHOPIFY_STORE}/admin/oauth/access_token`, { method: 'POST', body: '' }).catch(() => null);
  app.shopify.drafts.push({ id: 'gid://shopify/DraftOrder/1', name: '#D77', status: 'OPEN', poNumber: 'b100', tags: [], createdAt: '2026-12-01T00:00:00Z', customerId: 'gid://shopify/Customer/502', companyId: null, input: {}, lines: [] });
  await app.arrive(tableMail([CUPS], { id: 'one' }));
  await app.arrive(tableMail([CUPS], { id: 'two' }));
  expect(await app.points(2)).toEqual([
    'check: PO number B-100 is also on another email here, from 2026-12-16, that nobody has decided on yet.',
    'check: PO number B-100 was already used: draft order #D77 of 2026-12-01 in Shopify.',
  ]);
});

test('says when there is no PO number, or the email is a change', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS], { po: '', extra: 'We want to change our order.' }));
  expect(await app.points(1)).toEqual(['check: This looks like a change to an earlier order, or a cancellation.', 'check: There is no PO number, so a repeat of this order would not be noticed.']);
});

test('compares PO numbers and names the way people do', () => {
  for (const same of ['4500-1187', 'PO 45001187', 'po#4500-1187', 'P.O. No. 4500 1187']) expect(poKey(same)).toBe('45001187');
  expect(poKey('PORT-7')).toBe('PORT7');
  expect(similar('Sample Cafe, Inc.', 'SAMPLE CAFE')).toBe(true);
  expect(similar('Sample Cafe', 'Example Bakery')).toBe(false);
});
