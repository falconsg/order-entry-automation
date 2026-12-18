/**
 * The built Worker in Cloudflare's own runtime (workerd, through Miniflare), with a real
 * Durable Object, its alarm and its storage. Only Shopify, Claude, Google and the
 * attachment server are replaced, with fixed answers.
 *
 *   signed email -> PDF fetched -> read -> compared -> sign in -> approve twice -> one draft order
 */
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';

const ORIGIN = 'https://orders.example.com';
const STORE = 'example-kitchen-supply.myshopify.com';
const APPROVER = 'sales@kitchen.example';
const SECRET = randomBytes(32);
const PDF = readFileSync('test/fixtures/files/invoice-1042.pdf');
const FILE = 'https://intake.example.com/attachments/1';
const drafts = [];
let pdfThatClaudeGot;
let mf;

const cup = {
  id: 'gid://shopify/ProductVariant/1', sku: 'CUP-1', displayName: 'Paper cups - Default Title', price: '4.80', inventoryQuantity: 90, inventoryPolicy: 'DENY',
  inventoryItem: { tracked: true }, product: { status: 'ACTIVE' },
};
const dana = { id: 'gid://shopify/Customer/1', displayName: 'Dana Example', defaultEmailAddress: { emailAddress: 'dana@cafe.example' } };
const answers = {
  Shop: () => ({ shop: { currencyCode: 'USD' } }),
  Customers: () => ({ customers: { nodes: [dana] } }),
  FindVariants: () => ({ productVariants: { nodes: [cup], pageInfo: { hasNextPage: false, endCursor: null } } }),
  OrdersByPo: () => ({ orders: { nodes: [] } }),
  RecentDrafts: () => ({ draftOrders: { nodes: drafts } }),
  DraftOrder: () => ({ draftOrder: drafts[0] }),
  DraftOrderCreate: ({ input }) => {
    const { countryCode: countryCodeV2, ...address } = input.shippingAddress;
    const lines = input.lineItems.map((l) => ({ quantity: l.quantity, variant: { id: l.variantId }, priceOverride: null, originalUnitPriceSet: { shopMoney: { amount: '4.80', currencyCode: 'USD' } } }));
    drafts.push({ id: 'gid://shopify/DraftOrder/5', name: '#D5', status: 'OPEN', poNumber: input.poNumber, tags: input.tags, createdAt: new Date().toISOString(), customer: { id: input.purchasingEntity.customerId }, purchasingEntity: null, shippingAddress: { ...address, countryCodeV2 }, lineItems: { nodes: lines } });
    return { draftOrderCreate: { draftOrder: { id: drafts[0].id, name: '#D5' }, userErrors: [] } };
  },
};

async function outside(request) {
  const { href } = new URL(request.url);
  if (href === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'google' });
  if (href === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json({ email: APPROVER, email_verified: true });
  if (href === FILE) return new Response(PDF);
  if (href === `https://${STORE}/admin/oauth/access_token`) return Response.json({ access_token: 'shopify', expires_in: 86399 });
  if (href === `https://${STORE}/admin/api/2026-10/graphql.json`) {
    const { query, variables } = await request.json();
    return Response.json({ data: answers[/(?:query|mutation) (\w+)/.exec(query)[1]](variables) });
  }
  if (href === 'https://api.anthropic.com/v1/messages') {
    const { model, messages } = await request.json();
    pdfThatClaudeGot = Buffer.from(messages[0].content[0].source.data, 'base64');
    const form = {
      kind: 'new_order', summary: 'Ten cups', customer_name: '', po_number: 'A-1', requested_date: '', currency: '', order_total: null, notes: '', has_more_orders: false,
      ship_to: { name: 'Sample Cafe', address1: '12 Sample Street', address2: '', city: 'Springfield', province_code: 'IL', zip: '62701', country_code: 'US' },
      lines: [{ sku: 'CUP-1', description: 'Cups', quantity: 10, unit: 'each', unit_price: 4.8, line_total: 48 }],
    };
    return Response.json({
      id: 'msg_1', type: 'message', role: 'assistant', model, content: [{ type: 'text', text: JSON.stringify(form) }],
      stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
    });
  }
  return new Response('unexpected request in test', { status: 500 });
}

before(() => {
  assert.ok(readdirSync('dist').includes('index.js'), 'run npm run build:check first');
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: 'dist/index.js',
      compatibilityDate: '2026-12-01',
      compatibilityFlags: ['global_fetch_strictly_public'],
      durableObjects: { ORDERS: { className: 'OrdersObject', useSQLite: true } },
      bindings: {
        BUSINESS_NAME: 'Example Kitchen Supply',
        TIME_ZONE: 'America/Chicago',
        APPROVER_EMAILS: APPROVER,
        CREATE_ENABLED: 'true',
        SHOPIFY_STORE: STORE,
        SHOPIFY_CLIENT_ID: 's',
        SHOPIFY_CLIENT_SECRET: 's',
        INTAKE_SIGNING_SECRET: `whsec_${SECRET.toString('base64')}`,
        ANTHROPIC_API_KEY: 'a',
        GOOGLE_CLIENT_ID: 'g',
        GOOGLE_CLIENT_SECRET: 'g',
        COOKIE_KEY: randomBytes(32).toString('base64url'),
      },
      outboundService: outside,
    }),
  );
});
after(() => mf.dispose());

/** An email as gmail-webhook sends it, signed with Node's crypto and not the Worker's own code. */
function email(secret = SECRET) {
  const id = 'em_runtime';
  const at = String(Math.floor(Date.now() / 1000));
  const pass = { result: 'pass', domain: 'cafe.example' };
  const body = JSON.stringify({
    version: '1.0', type: 'email.received', id, route: 'orders', mailbox: 'orders@kitchen.example', warnings: [],
    message: {
      id: '1', threadId: '1', internetMessageId: null, from: { name: 'Dana Example', address: 'dana@cafe.example' }, replyTo: [], to: [], cc: [],
      subject: 'Order A-1', receivedAt: '2026-12-15T10:00:00Z', sentAt: null, text: 'See the PDF', htmlText: null,
      attachments: [{ id: '1', name: 'order.pdf', type: 'application/pdf', size: PDF.length, sha256: createHash('sha256').update(PDF).digest('hex'), inline: false, url: FILE, urlExpiresAt: '2030-01-01T00:00:00Z' }],
      authentication: { checkedBy: 'mx.google.com', senderVerified: true, spf: pass, dkim: [pass], dmarc: pass },
    },
  });
  const signature = createHmac('sha256', secret).update(`${id}.${at}.${body}`).digest('base64');
  return mf.dispatchFetch(`${ORIGIN}/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'webhook-id': id, 'webhook-timestamp': at, 'webhook-signature': `v1,${signature}` },
    body,
  });
}

const jar = new Map();
async function browse(path, form) {
  const response = await mf.dispatchFetch(ORIGIN + path, {
    redirect: 'manual',
    method: form ? 'POST' : 'GET',
    headers: {
      Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
      ...(form ? { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    ...(form ? { body: new URLSearchParams(form).toString() } : {}),
  });
  for (const cookie of response.headers.getSetCookie()) {
    const [name, value] = cookie.split(';')[0].split(/=(.*)/s);
    if (value) jar.set(name, value);
    else jar.delete(name);
  }
  return response;
}

/** The alarm that reads an email runs a moment after it arrived. */
async function until(check) {
  for (let i = 0; i < 100; i++) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out');
}

test('from a signed email to one draft order', async () => {
  assert.equal((await email(randomBytes(32))).status, 401);
  assert.deepEqual((await Promise.all([email(), email()])).map((r) => r.status).sort(), [200, 204]);

  const state = new URL((await browse('/login')).headers.get('Location')).searchParams.get('state');
  assert.equal((await browse(`/login/callback?code=c&state=${encodeURIComponent(state)}`)).headers.get('Location'), '/orders');
  const list = await until(async () => {
    const html = await (await browse('/orders')).text();
    return html.includes('Ready to approve') && html;
  });
  assert.equal(list.match(/href="\/orders\/\d+"/g).length, 1);
  assert.deepEqual(pdfThatClaudeGot, PDF);

  const page = await (await browse('/orders/1')).text();
  assert.match(page, /Known for this customer/);
  assert.deepEqual(Buffer.from(await (await browse('/orders/1/files/1')).arrayBuffer()), PDF);

  // One person, two clicks, one draft order.
  const fields = Object.fromEntries([...page.matchAll(/<input (?!type="checkbox")[^>]*name="([^"]+)" value="([^"]*)"/g)].map(([, name, value]) => [name, value]));
  await Promise.all([browse('/orders/1', { ...fields, do: 'approve' }), browse('/orders/1', { ...fields, do: 'approve' })]);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].poNumber, 'A-1');
  const done = await (await browse('/orders/1')).text();
  assert.match(done, /Draft order #D5 was approved by sales@kitchen\.example/);
  assert.doesNotMatch(done, /not exactly what was approved/);
});
