/**
 * A stand-in for one Shopify store. It runs this app's real GraphQL requests against
 * shopify-schema.graphql, a cut-down copy of Shopify's published schema, so a wrong field
 * name or type fails here too. The store, its customers and its prices are made up.
 *
 * Modeled on:
 *   https://shopify.dev/docs/apps/build/authentication-authorization/client-credentials-grant
 *   https://shopify.dev/docs/api/usage/response-codes
 *   https://shopify.dev/docs/apps/build/apis/graphql-admin/rate-limits
 *   https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/draftOrderCreate
 */
import { readFileSync } from 'node:fs';
import { buildSchema, graphql } from 'graphql';
import type { Fetcher } from '../src/http';
import { API_VERSION } from '../src/shopify/queries';

export type Misbehavior =
  /** Creates the draft order, then the connection drops before the answer arrives. */
  | 'created_but_no_answer'
  /** The connection drops and nothing was created. */
  | 'not_created_no_answer'
  | 'server_error'
  | 'throttled'
  | 'refused'
  | 'no_permission';

const gid = (type: string, id: number | string) => `gid://shopify/${type}/${id}`;
const usd = (amount: number) => ({ amount: amount.toFixed(2), currencyCode: 'USD' });

export interface FakeVariant {
  id: string;
  sku: string;
  name: string;
  price: number;
  stock: number | null;
  status: 'ACTIVE' | 'ARCHIVED' | 'DRAFT';
  policy: 'DENY' | 'CONTINUE';
}

/** Prices and rules for one company location, by SKU. */
type Deals = Record<string, { price?: number; breaks?: [from: number, price: number][]; minimum?: number; increment?: number }>;

interface FakeCompany {
  id: string;
  name: string;
  locations: { id: string; name: string; deals: Deals }[];
  contacts: { id: string; customer: string }[];
}

interface FakePurchase {
  id: string;
  name: string;
  poNumber: string | null;
  createdAt: string;
  customerId: string | null;
  companyId: string | null;
}

export interface FakeDraft extends FakePurchase {
  status: 'OPEN';
  tags: string[];
  input: Record<string, any>;
  lines: { variantId: string; quantity: number; price: number; override: number | null }[];
}

const variant = (n: number, sku: string, name: string, price: number, stock: number | null, more: Partial<FakeVariant> = {}): FakeVariant => ({
  id: gid('ProductVariant', 7000 + n),
  sku,
  name,
  price,
  stock,
  status: 'ACTIVE',
  policy: 'DENY',
  ...more,
});

const schema = buildSchema(readFileSync('demo/shopify-schema.graphql', 'utf8'));

export class FakeShopify {
  readonly variants: FakeVariant[] = [
    variant(1, 'CUP-12OZ-WH', 'Paper cups 12 oz, white (50)', 4.8, 900),
    variant(2, 'LID-12OZ-BK', 'Lids for 12 oz cups, black (50)', 3.1, 640),
    variant(3, 'NAP-LUNCH-500', 'Lunch napkins (500)', 11.25, 210),
    variant(4, 'GLV-NITR-M', 'Nitrile gloves, medium (100)', 9.4, 35),
    variant(5, 'GLV-NITR-L', 'Nitrile gloves, large (100)', 9.4, 120),
    variant(6, 'STR-WOOD-1000', 'Wooden stirrers (1000)', 7.9, 88),
    variant(7, 'TRAY-FULL-AL', 'Aluminum tray, full size', 1.35, null),
    variant(8, 'APR-COTTON-BK', 'Cotton apron, black', 14.5, 42),
  ];
  readonly customers = [
    { id: gid('Customer', 501), name: 'Dana Example', email: 'dana@cafe.example' },
    { id: gid('Customer', 502), name: 'Example Bakery', email: 'orders@bakery.example' },
    { id: gid('Customer', 503), name: 'Robin Sample', email: 'purchasing@hotel.example' },
  ];
  readonly companies: FakeCompany[] = [
    {
      id: gid('Company', 61),
      name: 'Sample Cafe',
      locations: [{ id: gid('CompanyLocation', 611), name: 'Sample Cafe', deals: { 'CUP-12OZ-WH': { price: 4.5, breaks: [[100, 4.2]], minimum: 10, increment: 10 } } }],
      contacts: [{ id: gid('CompanyContact', 612), customer: gid('Customer', 501) }],
    },
    {
      id: gid('Company', 62),
      name: 'Harbor Example Hotel',
      locations: [
        { id: gid('CompanyLocation', 621), name: 'Main kitchen', deals: {} },
        { id: gid('CompanyLocation', 622), name: 'Rooftop bar', deals: { 'STR-WOOD-1000': { price: 7.25 } } },
      ],
      contacts: [{ id: gid('CompanyContact', 623), customer: gid('Customer', 503) }],
    },
  ];
  readonly orders: (FakePurchase & { cancelledAt: string | null })[] = [
    { id: gid('Order', 9001), name: '#1042', poNumber: 'PO-4400', createdAt: '2026-11-20T10:00:00Z', cancelledAt: null, customerId: gid('Customer', 501), companyId: gid('Company', 61) },
  ];
  readonly drafts: FakeDraft[] = [];
  /** Names of the GraphQL operations that ran, in order. */
  readonly operations: string[] = [];
  tokensGiven = 0;
  /** How to treat the next request that creates a draft order. */
  nextCreate: Misbehavior | null = null;
  /** Answer the next requests of any kind like this. */
  nextRequests: ('down' | 'throttled' | 'expired_token')[] = [];
  private token: string | null = null;
  private clock: () => number;

  constructor(private readonly options: { store: string; clientId: string; clientSecret: string; now: () => number }) {
    this.clock = options.now;
  }

  readonly fetch: Fetcher = async (input, init = {}) => {
    const { store, clientId, clientSecret } = this.options;
    if (init.method !== 'POST') throw new Error(`Unexpected request in the demo: ${input}`);
    if (input === `https://${store}/admin/oauth/access_token`) {
      const form = new URLSearchParams(String(init.body));
      if (form.get('grant_type') !== 'client_credentials' || form.get('client_id') !== clientId || form.get('client_secret') !== clientSecret) {
        return new Response('Oauth error application_cannot_be_found: Could not find Shopify API application', { status: 400 });
      }
      this.token = `shpat_demo_${++this.tokensGiven}`;
      return Response.json({ access_token: this.token, scope: 'read_products,write_draft_orders', expires_in: 86399 });
    }
    if (input !== `https://${store}/admin/api/${API_VERSION}/graphql.json`) throw new Error(`Unexpected request in the demo: ${input}`);

    const behavior = this.nextRequests.shift();
    if (behavior === 'down') throw new Error('connection lost');
    if (behavior === 'expired_token') this.token = null;
    if (!this.token || new Headers(init.headers).get('X-Shopify-Access-Token') !== this.token) {
      return Response.json({ errors: '[API] Invalid API key or access token (unrecognized login or wrong password)' }, { status: 401 });
    }
    if (behavior === 'throttled') return this.throttled();

    const { query, variables } = JSON.parse(String(init.body));
    const name = /(?:query|mutation)\s+(\w+)/.exec(query)![1];
    const create = name === 'DraftOrderCreate' ? this.nextCreate : null;
    if (create) this.nextCreate = null;
    if (create === 'throttled') return this.throttled();
    if (create === 'server_error') return new Response('Internal Server Error', { status: 500 });
    if (create === 'not_created_no_answer') throw new Error('connection lost');
    if (create === 'no_permission') {
      return Response.json({
        data: { draftOrderCreate: null },
        errors: [{ message: 'Access denied for draftOrderCreate field. Required access: `write_draft_orders` access scope.', path: ['draftOrderCreate'], extensions: { code: 'ACCESS_DENIED' } }],
      });
    }
    this.operations.push(name);
    const result = await graphql({ schema, source: query, variableValues: variables, rootValue: this.root(create === 'refused') });
    if (create === 'created_but_no_answer') throw new Error('connection lost');
    return Response.json(
      { ...result, extensions: { cost: { requestedQueryCost: 60, actualQueryCost: 20, throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 1980, restoreRate: 100 } } } },
      { headers: { 'X-Shopify-API-Version': API_VERSION } },
    );
  };

  private throttled = () =>
    Response.json({
      errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }],
      extensions: { cost: { requestedQueryCost: 60, actualQueryCost: null, throttleStatus: { maximumAvailable: 2000, currentlyAvailable: 10, restoreRate: 100 } } },
    });

  private root = (refuse: boolean) => ({
    shop: { currencyCode: 'USD' },
    productVariants: ({ query, first, after }: { query: string; first: number; after?: string }) => {
      const found = this.variants.filter((v) => matches(query, { sku: v.sku }, `${v.sku} ${v.name}`));
      const start = after ? Number(after) : 0;
      const end = start + first;
      return { nodes: found.slice(start, end).map(this.asVariant), pageInfo: { hasNextPage: end < found.length, endCursor: String(end) } };
    },
    nodes: ({ ids }: { ids: string[] }) => ids.map((id) => this.variants.find((v) => v.id === id)).map((v) => (v ? this.asVariant(v) : null)),
    customers: ({ query }: { query: string }) => ({
      nodes: this.customers.filter((c) => matches(query, { email: c.email }, `${c.name} ${c.email}`)).map((c) => this.asCustomer(c.id)),
    }),
    companies: ({ query }: { query: string }) => ({ nodes: this.companies.filter((c) => matches(query, {}, c.name)).map(this.asCompany) }),
    orders: ({ query }: { query: string }) => ({
      nodes: this.orders.filter((o) => matches(query, { po_number: o.poNumber ?? '' }, '')).map((o) => ({ ...o, ...this.purchaser(o) })),
    }),
    draftOrders: ({ query, first }: { query?: string; first: number }) => ({
      nodes: [...this.drafts]
        .reverse()
        .filter((d) => !query || matches(query, { tag: d.tags.join(' ') }, ''))
        .slice(0, first)
        .map(this.asDraft),
    }),
    draftOrder: ({ id }: { id: string }) => {
      const draft = this.drafts.find((d) => d.id === id);
      return draft ? this.asDraft(draft) : null;
    },
    draftOrderCreate: ({ input }: { input: Record<string, any> }) => (refuse ? refused('Address country is not supported') : this.create(input)),
  });

  private create(input: Record<string, any>) {
    if (!input.lineItems?.length) return refused('Add at least 1 product');
    const { customerId, purchasingCompany } = input.purchasingEntity ?? {};
    const location = this.companies.flatMap((c) => c.locations).find((l) => l.id === purchasingCompany?.companyLocationId);
    const lines: FakeDraft['lines'] = [];
    for (const item of input.lineItems) {
      const found = this.variants.find((v) => v.id === item.variantId);
      if (!found) return refused(`Product with ID ${String(item.variantId).split('/').at(-1)} is no longer available.`);
      const override = item.priceOverride ? Number(item.priceOverride.amount) : null;
      lines.push({ variantId: found.id, quantity: item.quantity, price: this.price(found, location?.deals, item.quantity), override });
    }
    const n = this.drafts.length + 1;
    const draft: FakeDraft = {
      id: gid('DraftOrder', 8000 + n),
      name: `#D${n}`,
      status: 'OPEN',
      poNumber: input.poNumber ?? null,
      tags: input.tags ?? [],
      createdAt: new Date(this.clock()).toISOString(),
      customerId: customerId ?? null,
      companyId: purchasingCompany?.companyId ?? null,
      input: JSON.parse(JSON.stringify(input)),
      lines,
    };
    this.drafts.push(draft);
    return { draftOrder: this.asDraft(draft), userErrors: [] };
  }

  private price(v: FakeVariant, deals: Deals | undefined, quantity: number): number {
    const deal = deals?.[v.sku];
    return deal?.breaks?.filter(([from]) => from <= quantity).at(-1)?.[1] ?? deal?.price ?? v.price;
  }

  private asVariant = (v: FakeVariant) => ({
    __typename: 'ProductVariant',
    id: v.id,
    sku: v.sku,
    displayName: `${v.name} - Default Title`,
    price: v.price.toFixed(2),
    inventoryQuantity: v.stock ?? 0,
    inventoryPolicy: v.policy,
    inventoryItem: { tracked: v.stock !== null },
    product: { status: v.status },
    contextualPricing: ({ context }: { context: { companyLocationId?: string } }) => {
      const deal = this.companies.flatMap((c) => c.locations).find((l) => l.id === context.companyLocationId)?.deals[v.sku];
      return {
        price: usd(deal?.price ?? v.price),
        quantityRule: { minimum: deal?.minimum ?? 1, maximum: null, increment: deal?.increment ?? 1 },
        quantityPriceBreaks: { nodes: (deal?.breaks ?? []).map(([minimumQuantity, price]) => ({ minimumQuantity, price: usd(price) })) },
      };
    },
  });

  private asCompany = (c: FakeCompany) => ({ id: c.id, name: c.name, mainContact: { id: c.contacts[0].id }, locations: { nodes: c.locations } });

  private asCustomer = (id: string) => {
    const customer = this.customers.find((c) => c.id === id)!;
    return {
      id,
      displayName: customer.name,
      defaultEmailAddress: { emailAddress: customer.email },
      companyContactProfiles: this.companies.flatMap((c) => c.contacts.filter((x) => x.customer === id).map((x) => ({ id: x.id, company: this.asCompany(c) }))),
    };
  };

  private purchaser = ({ customerId, companyId }: FakePurchase, locationId?: string) => ({
    customer: customerId ? { id: customerId } : null,
    purchasingEntity: companyId ? { __typename: 'PurchasingCompany', company: { id: companyId }, location: { id: locationId } } : customerId ? { __typename: 'Customer', id: customerId } : null,
  });

  private asDraft = (d: FakeDraft) => ({
    ...d,
    ...this.purchaser(d, d.input.purchasingEntity?.purchasingCompany?.companyLocationId),
    shippingAddress: d.input.shippingAddress && { ...d.input.shippingAddress, countryCodeV2: d.input.shippingAddress.countryCode },
    lineItems: {
      nodes: d.lines.map((line) => ({
        quantity: line.quantity,
        variant: this.asVariant(this.variants.find((v) => v.id === line.variantId)!),
        priceOverride: line.override === null ? null : usd(line.override),
        originalUnitPriceSet: { shopMoney: usd(line.price) },
      })),
    },
  });
}

const refused = (message: string) => ({ draftOrder: null, userErrors: [{ field: null, message }] });

/** Search like Shopify's: loose, in any case, with OR and a star for the start of a word. */
function matches(query: string, fields: Record<string, string>, everything: string): boolean {
  return query.split(/ OR (?=(?:[^"\\]|\\.|"(?:\\.|[^"\\])*")*$)/).some((term) => {
    const [, field, quoted, plain] = /^(?:(\w+):)?(?:"((?:\\.|[^"\\])*)"|(.*))$/.exec(term.trim())!;
    const value = (quoted?.replace(/\\(.)/g, '$1') ?? plain ?? '').toLowerCase();
    const text = (field ? (fields[field] ?? '') : everything).toLowerCase();
    if (plain?.endsWith('*')) return text.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(value.slice(0, -1)));
    return value !== '' && text.includes(value);
  });
}
