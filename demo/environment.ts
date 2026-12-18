/** The whole Worker on a laptop: SQLite in memory, a made-up wholesaler, no accounts and no keys. */
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { randomToken } from '../src/crypto';
import type { Env } from '../src/env';
import type { Fetcher } from '../src/http';
import { handle } from '../src/index';
import { serviceFor, type World } from '../src/services';
import { readSettings } from '../src/settings';
import { asOrders, OrderStore, type Sql } from '../src/store/store';
import { createSession } from '../src/web/sign-in';
import { FakeClaude } from './fake-claude';
import { FakeShopify } from './fake-shopify';
import { delivery, type Mail } from './mail';

export const APPROVER = 'sales@kitchen.example';

/** Node's SQLite behind the small interface the store needs. */
function nodeSql(): Sql {
  const db = new DatabaseSync(':memory:');
  return {
    exec(query, ...values) {
      if (/^\s*CREATE TABLE/.test(query)) {
        db.exec(query);
        return { toArray: () => [] };
      }
      const rows = db.prepare(query).all(...values.map((v) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v))) as Record<string, any>[];
      return { toArray: () => rows };
    },
  };
}

export class Demo {
  readonly orders = asOrders(new OrderStore(nodeSql()));
  readonly claude = new FakeClaude();
  readonly shopify: FakeShopify;
  readonly env: Env;
  /** What the attachment links lead to. Tests can take files away. */
  readonly files = new Map<string, Uint8Array>();
  /** Extra answers for other addresses, such as Google in the tests. */
  elsewhere: Fetcher = async (input) => {
    throw new Error(`Unexpected request in the demo: ${input}`);
  };
  now: () => number;
  private readonly world: World;

  constructor(
    readonly origin = 'https://orders.example.com',
    options: { now?: () => number; env?: Partial<Env> } = {},
  ) {
    this.now = options.now ?? Date.now;
    const store = 'example-kitchen-supply.myshopify.com';
    const [clientId, clientSecret] = [randomToken(), randomToken()];
    this.env = {
      ORDERS: {} as Env['ORDERS'],
      BUSINESS_NAME: 'Example Kitchen Supply',
      TIME_ZONE: 'America/Chicago',
      APPROVER_EMAILS: APPROVER,
      CREATE_ENABLED: 'true',
      SHOPIFY_STORE: store,
      SHOPIFY_CLIENT_ID: clientId,
      SHOPIFY_CLIENT_SECRET: clientSecret,
      SHOPIFY_B2B: 'true',
      INTAKE_SIGNING_SECRET: `whsec_${randomBytes(32).toString('base64')}`,
      ANTHROPIC_API_KEY: 'not-used',
      GOOGLE_CLIENT_ID: 'not-used',
      GOOGLE_CLIENT_SECRET: 'not-used',
      COOKIE_KEY: randomToken(),
      ...options.env,
    };
    this.shopify = new FakeShopify({ store, clientId, clientSecret, now: () => this.now() });
    this.world = { orders: this.orders, fetcher: this.fetcher, now: () => this.now(), wait: async () => {}, tokens: new Map() };
  }

  private readonly fetcher: Fetcher = async (input, init) => {
    if (input.startsWith(`https://${this.env.SHOPIFY_STORE}/`)) return this.shopify.fetch(input, init);
    if (input.startsWith('https://api.anthropic.com/')) return this.claude.fetch(input, init);
    if (input.startsWith('https://intake.example.com/')) {
      const file = this.files.get(input);
      return file ? new Response(file as Uint8Array<ArrayBuffer>) : new Response('Not found', { status: 404 });
    }
    return this.elsewhere(input, init);
  };

  /** One request to the Worker. */
  request = (request: Request): Promise<Response> => handle(request, this.env, this.world);

  /** An email arrives. It is stored at once and read afterwards, like on the server. */
  async deliver(mail: Mail): Promise<Response> {
    const { request, files } = delivery(mail, { url: `${this.origin}/email`, secret: this.env.INTAKE_SIGNING_SECRET!, now: this.now() });
    files.forEach((bytes, url) => this.files.set(url, bytes));
    return this.request(request);
  }

  /** What the Durable Object's alarm does: read whatever is due. */
  async readDue(): Promise<void> {
    while (await serviceFor(readSettings(this.env).settings, this.world).processNext());
  }

  signIn = (): Promise<string> => createSession(this.orders, APPROVER, this.now());
}
