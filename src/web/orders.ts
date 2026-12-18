/**
 * Routes for the orders page. Every request needs a session whose email is on the list of
 * approvers right now. Every change also needs the session's form token and must come from this site.
 */
import { sameSecret, sha256 } from '../crypto';
import { MAX_LINES } from '../reading/claude';
import { csvText } from '../reading/files';
import type { ApproveResult, OrderService } from '../orders/service';
import { emptyEntry } from '../orders/service';
import type { Address, Entry } from '../orders/types';
import type { Settings } from '../settings';
import type { Order, Orders } from '../store/store';
import { readCookie, redirect } from './cookies';
import { htmlResponse, messagePage } from './html';
import { listPage, orderPage } from './order-pages';
import { isApprover, SESSION_COOKIE } from './sign-in';

const MAX_FORM_BYTES = 131_072;

const MESSAGES: Record<string, string> = {
  saved: 'Saved and compared with Shopify again.',
  edited: 'You changed something, so nothing was created yet. Look at the new comparison, then approve.',
  stale: 'Nothing was done, because this order changed since you opened it. This is how it is now.',
  rejected: 'Rejected. Nothing was created.',
  reopened: 'It is back in the list.',
  settled: 'Thank you, that is settled.',
  not_found: 'No draft order with this tag was found in Shopify. It can take a moment to appear.',
  created: 'The draft order was created in Shopify.',
  changed: 'Nothing was created yet, because something changed in Shopify or here since this was last checked. Look again, then approve.',
  stopped: 'Nothing was created. The red points have to be fixed first.',
  unconfirmed: 'Nothing was created. Look at the yellow points and tick the box first.',
  switched_off: 'Nothing was created. Approving is switched off on this server.',
  gone: 'Nothing was done, because this order changed since you opened it. This is how it is now.',
  // In these cases the order's own note says what happened.
  refused: '',
  try_again: '',
  unknown: '',
} satisfies Record<ApproveResult, string> & Record<string, string>;

interface Session {
  idHash: string;
  email: string;
  csrf: string;
}

export interface PageContext {
  settings: Settings;
  orders: Orders;
  service: OrderService;
  now: () => number;
}

async function currentSession(request: Request, { settings, orders, now }: PageContext): Promise<Session | null> {
  const id = readCookie(request, SESSION_COOKIE);
  if (!id) return null;
  const idHash = await sha256(id);
  const session = await orders.session(idHash, now());
  return session && isApprover(session.email, settings) ? { ...session, idHash } : null;
}

async function checkedForm(request: Request, session: Session): Promise<URLSearchParams | null> {
  if (request.headers.get('Origin') !== new URL(request.url).origin) return null;
  if (!(Number(request.headers.get('Content-Length') ?? Number.NaN) <= MAX_FORM_BYTES)) return null;
  const form = new URLSearchParams(await request.text());
  return (await sameSecret(form.get('csrf') ?? '', session.csrf)) ? form : null;
}

export async function handleOrders(request: Request, context: PageContext): Promise<Response> {
  const { orders, service, now } = context;
  const url = new URL(request.url);
  const session = await currentSession(request, context);
  if (!session) {
    if (request.method === 'GET') return redirect('/login');
    // Browsers silently refuse to follow a form to Google's sign-in page, so say what happened.
    return messagePage('You were signed out', 'Nothing was created or changed. Sign in and try again.', 403, { href: '/login', label: 'Sign in' });
  }
  const match = /^\/orders\/(\d{1,15})(?:\/files\/(\d{1,15}))?$/.exec(url.pathname);
  const id = Number(match?.[1]);
  const key = url.searchParams.get('m') ?? '';
  const message = Object.hasOwn(MESSAGES, key) ? MESSAGES[key] : undefined;

  if (request.method === 'GET') {
    if (url.pathname === '/orders') return showList(context, session, message);
    if (match?.[2]) return showPdf(await orders.file(id, Number(match[2])));
    const order = match ? await orders.order(id, now()) : null;
    return order ? showOrder(context, session, order, message) : redirect('/orders');
  }
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const form = await checkedForm(request, session);
  if (!form) {
    return messagePage('Please try again', 'This form has expired. Nothing was created or changed.', 403, { href: '/orders', label: 'Back to the orders' });
  }
  if (url.pathname === '/logout') {
    await orders.endSession(session.idHash);
    return messagePage('Signed out', 'You are signed out.', 200, { href: '/login', label: 'Sign in' });
  }
  const order = match && !match[2] ? await orders.order(id, now()) : null;
  if (!order) return redirect('/orders');
  const back = (m: string) => redirect(`/orders/${id}?m=${m}`);
  if (Number(form.get('version')) !== order.version) return back('stale');

  const move = async (from: Order['status'][], to: 'waiting' | 'rejected' | 'created', action: string, m: string) => {
    if (!(await orders.move(id, from, to, session.email, now()))) return back('stale');
    await orders.addActivity(session.email, `${action} order ${id}`, now());
    return back(m);
  };
  switch (form.get('do')) {
    case 'save':
    case 'approve': {
      const isApproval = form.get('do') === 'approve';
      if (order.status !== 'waiting') return back('stale');
      const entry = entryFromForm(form, order);
      // What is approved is always what was on screen, never something typed but not compared yet.
      if (!isApproval || JSON.stringify(entry) !== JSON.stringify(order.entry)) {
        if (!(await service.correct(id, order.version, entry, session.email))) return back('stale');
        return back(isApproval ? 'edited' : 'saved');
      }
      return back(await service.approve(id, order.version, form.get('confirm') === 'yes', session.email));
    }
    case 'reject':
      return move(['waiting'], 'rejected', 'rejected', 'rejected');
    case 'reopen':
      return move(['rejected', 'not_order'], 'waiting', 'brought back', 'reopened');
    case 'look':
      return back((await service.lookAgain(id, session.email)) ? 'created' : 'not_found');
    case 'found':
      return move(['unknown'], 'created', 'says the draft order is in Shopify for', 'settled');
    case 'missing':
      return move(['unknown'], 'waiting', 'says no draft order is in Shopify for', 'settled');
    default:
      return back('stale');
  }
}

/** Read the corrections. Anything that was not on the page can't be slipped in. */
export function entryFromForm(form: URLSearchParams, order: Order): Entry {
  const old = order.entry ?? emptyEntry();
  const text = (name: string, max: number) => (form.get(name) ?? '').replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, max);
  const quantity = (name: string) => {
    const value = text(name, 20).replaceAll(',', '');
    return value && Number.isFinite(Number(value)) ? Number(value) : null;
  };
  const buyerEmail = text('buyerEmail', 254);
  const buyerKey = (): string | null => {
    if (buyerEmail !== old.buyerEmail) return null; // another address asks for another customer
    if (!form.has('buyer')) return old.buyerKey;
    const picked = order.review?.buyerOptions.find((b) => b.key === form.get('buyer'))?.key ?? null;
    // The list starts on the customer that was found, which is not a choice a person made.
    return old.buyerKey === null && picked === order.review?.buyer?.key ? null : picked;
  };
  const ship = (name: keyof Address, max: number) => text(`ship-${name}`, max);

  const lines = old.lines.map((line, i) => {
    const sku = text(`sku-${line.id}`, 100);
    const candidate = order.review?.lines[i]?.candidates.find((c) => c.id === form.get(`variant-${line.id}`));
    const product =
      sku !== line.sku
        ? { sku, variantId: null } // a typed SKU wins over a picked product
        : candidate
          ? { sku: candidate.sku || line.sku, variantId: candidate.id }
          : { sku: line.sku, variantId: line.variantId };
    return {
      ...line,
      ...product,
      quantity: quantity(`quantity-${line.id}`),
      price: form.has(`price-${line.id}`) ? (form.get(`price-${line.id}`) === 'order' ? ('order' as const) : ('shopify' as const)) : line.price,
      leftOut: form.get(`out-${line.id}`) === 'yes',
    };
  });
  const added = text('sku-new', 100);
  if (added && lines.length < MAX_LINES) {
    const id = Math.max(0, ...lines.map((l) => l.id)) + 1;
    lines.push({ id, written: null, sku: added, variantId: null, quantity: quantity('quantity-new'), price: 'shopify', leftOut: false });
  }
  return {
    buyerKey: buyerKey(),
    buyerEmail,
    poNumber: text('poNumber', 60),
    requestedDate: /^\d{4}-\d{2}-\d{2}$/.test(text('requestedDate', 10)) ? text('requestedDate', 10) : '',
    shipTo: {
      name: ship('name', 120),
      address1: ship('address1', 200),
      address2: ship('address2', 200),
      city: ship('city', 100),
      provinceCode: ship('provinceCode', 10).toUpperCase(),
      zip: ship('zip', 20),
      countryCode: /^[a-z]{2}$/i.test(ship('countryCode', 2)) ? ship('countryCode', 2).toUpperCase() : '',
    },
    note: (form.get('note') ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 1000),
    lines,
  };
}

async function showList({ settings, orders, now }: PageContext, session: Session, message?: string): Promise<Response> {
  const [open, reading, decided, notOrders, activity] = await Promise.all([
    orders.list(['waiting', 'unknown', 'creating'], 200, now()),
    orders.list(['reading'], 50, now()),
    orders.list(['created', 'rejected'], 50, now()),
    orders.list(['not_order'], 30, now()),
    orders.activity(30),
  ]);
  const { businessName, timeZone, createEnabled } = settings;
  return htmlResponse(listPage({ businessName, timeZone, createEnabled, email: session.email, csrf: session.csrf, open, reading, decided, notOrders, activity, message }));
}

async function showOrder({ settings, orders }: PageContext, session: Session, order: Order, message?: string): Promise<Response> {
  const tables = new Map<number, string>();
  for (const file of order.files.filter((f) => f.kind === 'csv' && !f.problem)) {
    const stored = await orders.file(order.id, file.id);
    if (stored) tables.set(file.id, csvText(stored.bytes));
  }
  const { timeZone, createEnabled, shopifyStore } = settings;
  return htmlResponse(orderPage({ csrf: session.csrf, timeZone, createEnabled, storeHandle: shopifyStore.split('.')[0], order, tables, message }));
}

/** The PDF as it came. The type is fixed here, so a file can't pose as a web page on this site. */
function showPdf(file: { kind: string; bytes: Uint8Array } | null): Response {
  if (file?.kind !== 'pdf') return new Response('Not found', { status: 404 });
  return new Response(file.bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'inline; filename="order.pdf"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'",
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  });
}
