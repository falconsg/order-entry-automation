/** The page where people decide, and the one write that follows. */
import { beforeEach, expect, test, vi } from 'vitest';
import { approverBrowser, Browser, noticeOn } from '../demo/browser';
import { MAIL } from '../demo/mail';
import { MINUTE, setUp, tableMail } from './helpers';

beforeEach(() => vi.restoreAllMocks());

const CUPS = 'CUP-12OZ-WH | Paper cups | 10 | each | 4.80';
const creates = (app: Awaited<ReturnType<typeof setUp>>) => app.shopify.operations.filter((name) => name === 'DraftOrderCreate').length;

test('creates exactly what was approved, as a draft', async () => {
  const app = await setUp();
  await app.arrive();
  const page = await app.person.press(1, 'approve');
  expect(noticeOn(page)).toBe('The draft order was created in Shopify.');
  expect(page).toContain('https://admin.shopify.com/store/example-kitchen-supply/draft_orders/8001');
  const { ref } = await app.order(1);
  expect(app.shopify.drafts).toHaveLength(1);
  expect(app.shopify.drafts[0].input).toEqual({
    purchasingEntity: { purchasingCompany: { companyId: 'gid://shopify/Company/61', companyContactId: 'gid://shopify/CompanyContact/612', companyLocationId: 'gid://shopify/CompanyLocation/611' } },
    lineItems: [
      { variantId: 'gid://shopify/ProductVariant/7001', quantity: 120 },
      { variantId: 'gid://shopify/ProductVariant/7002', quantity: 120 },
      { variantId: 'gid://shopify/ProductVariant/7006', quantity: 4 },
    ],
    shippingAddress: { company: 'Sample Cafe', address1: '12 Sample Street', city: 'Springfield', provinceCode: 'IL', zip: '62701', countryCode: 'US' },
    poNumber: '4500-1187',
    customAttributes: [{ key: 'Requested date', value: '2026-12-22' }],
    note: `Please use the back door\n\nOrder by email from dana@cafe.example, received 2026-12-15. ${ref}`,
    tags: [ref],
    visibleToCustomer: false,
  });
  expect((await app.order(1)).note).toBeNull();
});

test('two clicks at once create one draft order', async () => {
  const app = await setUp();
  await app.arrive();
  const page = await app.person.page('/orders/1');
  const answers = await Promise.all([1, 2, 3].map(() => app.person.send(page, '/orders/1', { do: 'approve' })));
  const [first, ...others] = answers.map((r) => r.headers.get('Location')).sort();
  expect(first).toBe('/orders/1?m=created');
  for (const other of others) expect(other).toMatch(/m=(stale|gone)$/);
  expect(creates(app)).toBe(1);
});

test('only one of two requests can claim an order', async () => {
  const app = await setUp();
  await app.arrive();
  const { version } = await app.order(1);
  const claim = () => app.demo.orders.claim(1, version, 'sales@kitchen.example', [], app.clock.now);
  expect([await claim(), await claim()]).toEqual([true, false]);
});

test('the price on the order is used only when a person chooses it', async () => {
  const app = await setUp();
  await app.arrive(tableMail(['CUP-12OZ-WH | Cups | 10 | each | 4.10', 'LID-12OZ-BK | Lids | 10 | each | 3.00']));
  await app.person.press(1, 'save', { 'price-1': 'order' });
  await app.person.press(1, 'approve', { confirm: 'yes' });
  expect(app.shopify.drafts[0].input.lineItems).toEqual([
    { variantId: 'gid://shopify/ProductVariant/7001', quantity: 10, priceOverride: { amount: '4.10', currencyCode: 'USD' } },
    { variantId: 'gid://shopify/ProductVariant/7002', quantity: 10 },
  ]);
  expect((await app.order(1)).note).toBeNull();
});

test('a person can correct, leave out and add lines', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS, 'XXX | Unknown thing | 3 | each | ']));
  await app.person.press(1, 'save', { 'quantity-1': '1,000', 'out-2': 'yes', 'sku-new': 'TRAY-FULL-AL', 'quantity-new': '7', poNumber: 'B-101', note: 'Call first' });
  const order = await app.order(1);
  expect(order.entry!.lines.map((l) => [l.sku, l.quantity, l.leftOut])).toEqual([['CUP-12OZ-WH', 1000, false], ['XXX', 3, true], ['TRAY-FULL-AL', 7, false]]);
  expect(order.review!.total).toBe(4809.45);
  await app.person.press(1, 'approve', { confirm: 'yes' });
  expect(app.shopify.drafts[0].lines.map((l) => l.quantity)).toEqual([1000, 7]);
  expect(app.shopify.drafts[0].poNumber).toBe('B-101');
});

test('what was typed but not compared yet is never approved', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS]));
  expect(noticeOn(await app.person.press(1, 'approve', { 'quantity-1': '20' }))).toMatch(/nothing was created yet/);
  expect(creates(app)).toBe(0);
  expect((await app.order(1)).review!.total).toBe(96);
});

test('a price that changed in Shopify is shown before anything is created', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS]));
  app.shopify.variants[0].price = 5.2;
  expect(noticeOn(await app.person.press(1, 'approve'))).toMatch(/something changed in Shopify/);
  expect(creates(app)).toBe(0);
  expect((await app.points(1)).join()).toContain('Shopify says $5.20');
  await app.person.press(1, 'approve', { confirm: 'yes' });
  expect(creates(app)).toBe(1);
});

test('red points can not be confirmed away, yellow ones need the tick', async () => {
  const app = await setUp();
  await app.arrive(MAIL.differs);
  expect(noticeOn(await app.person.press(1, 'approve', { confirm: 'yes' }))).toMatch(/red points/);
  await app.person.press(1, 'save', { 'out-2': 'yes' });
  expect(noticeOn(await app.person.press(1, 'approve'))).toMatch(/tick the box/);
  expect(creates(app)).toBe(0);
});

test('a product id that was not offered is ignored', async () => {
  const app = await setUp();
  await app.arrive(MAIL.differs);
  await app.person.press(1, 'save', { 'variant-2': 'gid://shopify/ProductVariant/7008', buyer: 'customer-501' });
  expect((await app.order(1)).review!.lines[1].variant).toBeNull();
  expect((await app.order(1)).review!.buyer!.name).toBe('Example Bakery');
});

test('two emails with one PO number: the second says so, even when both are open at once', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS], { id: 'one' }));
  await app.arrive(tableMail([CUPS], { id: 'two' }));
  const second = await app.person.page('/orders/2');
  await app.person.press(1, 'save');
  await Promise.all([
    app.person.send(await app.person.page('/orders/1'), '/orders/1', { do: 'approve', confirm: 'yes' }),
    app.person.send(second, '/orders/2', { do: 'approve', confirm: 'yes' }),
  ]);
  expect(creates(app)).toBe(1);
  // A person may still decide that it is a second order.
  const waiting = (await app.order(1)).status === 'waiting' ? 1 : 2;
  await app.person.press(waiting, 'save');
  expect((await app.points(waiting)).join()).toContain('was already used: #D1');
  expect(await app.person.page(`/orders/${waiting}`)).toContain('Not a repeat: create draft order');
  await app.person.press(waiting, 'approve', { confirm: 'yes' });
  expect(creates(app)).toBe(2);
});

// When Shopify does not cooperate

test('a lost answer is settled by the tag, not by sending again', async () => {
  const app = await setUp();
  await app.arrive();
  app.shopify.nextCreate = 'created_but_no_answer';
  await app.person.press(1, 'approve');
  expect((await app.order(1)).status).toBe('created');
  expect(app.shopify.drafts).toHaveLength(1);
  expect(creates(app)).toBe(1);
});

test('when nobody knows, a person decides', async () => {
  for (const problem of ['not_created_no_answer', 'server_error'] as const) {
    const app = await setUp();
    await app.arrive();
    app.shopify.nextCreate = problem;
    const page = await app.person.press(1, 'approve');
    expect(page).toContain('may or may not be in Shopify');
    expect(page).toContain((await app.order(1)).ref);
    expect(noticeOn(await app.person.press(1, 'look'))).toMatch(/No draft order with this tag/);
    expect((await app.order(1)).status).toBe('unknown');
    await app.person.press(1, 'missing');
    await app.person.press(1, 'approve');
    expect(app.shopify.drafts).toHaveLength(1);
  }
});

test('a draft order that shows up late is found instead of created again', async () => {
  const app = await setUp();
  await app.arrive();
  app.shopify.nextCreate = 'created_but_no_answer';
  // It is not in the list yet when the app looks for it right after the failure.
  const late: typeof app.shopify.drafts = [];
  const spy = vi.spyOn(app.shopify.drafts, 'push').mockImplementation((draft) => late.push(draft));
  await app.person.press(1, 'approve');
  expect((await app.order(1)).status).toBe('unknown');
  spy.mockRestore();
  app.shopify.drafts.push(...late);
  await app.person.press(1, 'missing'); // the person was wrong
  await app.person.press(1, 'approve', { confirm: 'yes' });
  await app.person.press(1, 'approve', { confirm: 'yes' });
  expect((await app.order(1)).status).toBe('created');
  expect(app.shopify.drafts).toHaveLength(1);
});

test('a late draft order that is not what was approved last is pointed out', async () => {
  const app = await setUp();
  await app.arrive(tableMail([CUPS]));
  app.shopify.nextCreate = 'created_but_no_answer';
  const late: typeof app.shopify.drafts = [];
  const spy = vi.spyOn(app.shopify.drafts, 'push').mockImplementation((draft) => late.push(draft));
  await app.person.press(1, 'approve');
  spy.mockRestore();
  await app.person.press(1, 'missing');
  await app.person.press(1, 'save', { buyerEmail: 'dana@cafe.example', 'ship-address1': '1 New Street' });
  app.shopify.drafts.push(...late);
  await app.person.press(1, 'approve', { confirm: 'yes' });
  const { status, note } = await app.order(1);
  expect(status).toBe('created');
  expect(note).toContain('the customer is not the same; the ship-to address is not the same');
  expect(app.shopify.drafts).toHaveLength(1);
});

test('an old draft order is still found by its tag', async () => {
  const app = await setUp();
  await app.arrive();
  app.shopify.nextCreate = 'not_created_no_answer';
  await app.person.press(1, 'approve');
  const { ref } = await app.order(1);
  const other = { name: '#D', status: 'OPEN' as const, poNumber: null, createdAt: '2026-12-01T00:00:00Z', customerId: null, companyId: null, input: {}, lines: [] };
  app.shopify.drafts.push({ ...other, id: 'gid://shopify/DraftOrder/1', tags: [ref] });
  for (let i = 2; i < 120; i++) app.shopify.drafts.push({ ...other, id: `gid://shopify/DraftOrder/${i}`, tags: [] });
  await app.person.press(1, 'look');
  expect(await app.order(1)).toMatchObject({ status: 'created', draftId: 'gid://shopify/DraftOrder/1' });
});

test('a clear no from Shopify leaves the order open', async () => {
  for (const [problem, message] of [['refused', 'Address country is not supported'], ['no_permission', 'missing a permission']] as const) {
    const app = await setUp();
    await app.arrive();
    app.shopify.nextCreate = problem;
    expect(await app.person.press(1, 'approve')).toContain(message);
    expect((await app.order(1)).status).toBe('waiting');
    await app.person.press(1, 'approve');
    expect(app.shopify.drafts).toHaveLength(1);
  }
});

test('waits and repeats only what Shopify says it did not run', async () => {
  const app = await setUp();
  await app.arrive();
  expect(app.shopify.tokensGiven).toBe(1); // although several requests ran side by side
  app.shopify.nextCreate = 'throttled';
  await app.person.press(1, 'approve');
  expect(app.shopify.drafts).toHaveLength(1);

  await app.arrive(tableMail([CUPS]));
  app.shopify.nextRequests = ['throttled', 'expired_token'];
  const before = app.shopify.tokensGiven;
  await app.person.press(2, 'approve');
  expect(app.shopify.drafts).toHaveLength(2);
  expect(app.shopify.tokensGiven).toBe(before + 1);
});

test('a request that died while creating ends as a question, not as a retry', async () => {
  const app = await setUp();
  await app.arrive();
  const { version } = await app.order(1);
  await app.demo.orders.claim(1, version, 'sales@kitchen.example', [], app.clock.now);
  expect((await app.order(1)).status).toBe('creating');
  app.clock.now += 4 * MINUTE;
  expect((await app.order(1)).status).toBe('unknown');
});

test('says so when the saved draft order is not what was approved', async () => {
  const app = await setUp();
  await app.arrive();
  const original = app.shopify.drafts.push.bind(app.shopify.drafts);
  app.shopify.drafts.push = (draft) => original({ ...draft, lines: draft.lines.map((l, i) => (i ? l : { ...l, quantity: 1 })) });
  expect(await app.person.press(1, 'approve')).toContain('line 1 has quantity 1 instead of 120');
  expect((await app.order(1)).status).toBe('created');
});

// Who may do what

test('CREATE_ENABLED is off unless it is switched on', async () => {
  const app = await setUp({ CREATE_ENABLED: undefined });
  await app.arrive();
  expect(await app.person.page('/orders/1')).not.toContain('value="approve"');
  expect(noticeOn(await app.person.press(1, 'approve'))).toMatch(/switched off/);
  expect(app.shopify.drafts).toHaveLength(0);
});

test('nothing works without a session, the form token and this site as the origin', async () => {
  const app = await setUp();
  await app.arrive();
  const stranger = new Browser(app.demo);
  for (const path of ['/orders', '/orders/1', '/orders/1/files/1']) expect((await stranger.request(path)).headers.get('Location')).toBe('/login');
  const page = await app.person.page('/orders/1');
  expect((await stranger.send(page, '/orders/1', { do: 'approve' })).status).toBe(403);
  expect((await app.person.send(page, '/orders/1', { do: 'approve', csrf: 'x' })).status).toBe(403);
  expect((await app.person.send(page, '/orders/1', { do: 'approve' }, 'https://evil.example')).status).toBe(403);
  expect(app.shopify.drafts).toHaveLength(0);
});

test('a person taken off the list is out at once', async () => {
  const app = await setUp();
  app.demo.env.APPROVER_EMAILS = 'other@kitchen.example';
  expect((await app.person.request('/orders')).headers.get('Location')).toBe('/login');
});

test('a page that is out of date changes nothing', async () => {
  const app = await setUp();
  await app.arrive();
  const old = await app.person.page('/orders/1');
  await (await approverBrowser(app.demo)).press(1, 'save', { 'quantity-1': '130' });
  expect((await app.person.send(old, '/orders/1', { do: 'approve' })).headers.get('Location')).toBe('/orders/1?m=stale');
  expect((await app.person.send(old, '/orders/1', { do: 'reject' })).headers.get('Location')).toBe('/orders/1?m=stale');
  expect(app.shopify.drafts).toHaveLength(0);
});

test('reject and bring back, and treat a wrongly sorted email as an order', async () => {
  const app = await setUp();
  await app.arrive();
  await app.person.press(1, 'reject');
  expect((await app.order(1)).status).toBe('rejected');
  await app.person.press(1, 'reopen');
  await app.person.press(1, 'approve');
  expect(app.shopify.drafts).toHaveLength(1);

  await app.arrive(tableMail([], { id: 'talk', text: 'please send ten packs of the white cups', from: MAIL.differs.from }));
  expect((await app.order(2)).status).toBe('not_order');
  await app.person.press(2, 'reopen');
  await app.person.press(2, 'save', { 'sku-new': 'CUP-12OZ-WH', 'quantity-new': '10' });
  await app.person.press(2, 'approve', { confirm: 'yes' });
  expect(app.shopify.drafts).toHaveLength(2);
});

test('text from emails and Shopify is shown as text', async () => {
  const app = await setUp();
  const bad = '<script>alert(1)</script>"\'';
  app.shopify.variants[0].name = bad;
  await app.arrive(tableMail([`CUP-12OZ-WH | ${bad} | 10 | each | 4.80`], { subject: bad, from: { name: bad, address: 'orders@bakery.example' } }));
  for (const path of ['/orders', '/orders/1']) {
    const response = await app.person.request(path);
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(await response.text()).not.toContain('<script');
  }
});

// Signing in

test('signs in with Google, and only people on the list', async () => {
  for (const [email, verified, allowed] of [['Sales@kitchen.example', true, true], ['sales@kitchen.example', false, false], ['dana@cafe.example', true, false]] as const) {
    const app = await setUp();
    const browser = new Browser(app.demo);
    const google = new URL((await browser.request('/login')).headers.get('Location')!);
    app.demo.elsewhere = async (url) => Response.json(url.includes('token') ? { access_token: 'g' } : { email, email_verified: verified });
    const wrong = await browser.request('/login/callback?code=c&state=wrong');
    expect(wrong.status).toBe(400);
    const state = encodeURIComponent(google.searchParams.get('state')!);
    const response = await browser.request(`/login/callback?code=c&state=${state}`);
    expect(response.status).toBe(allowed ? 303 : 403);
    expect((await browser.request('/orders')).status).toBe(allowed ? 200 : 303);
  }
});

test('the only thing this app can write to Shopify is a new draft order', async () => {
  const queries = Object.values(await import('../src/shopify/queries')).join('\n');
  expect(queries.match(/mutation[\s\S]*?\{\s*\w+/g)).toHaveLength(1);
  expect(queries).toMatch(/mutation DraftOrderCreate\(.*\) \{\s*draftOrderCreate\(/);
  expect(queries).not.toMatch(/draftOrder(Complete|InvoiceSend|Update|Delete)|orderCreate/);
});
