/** The list of orders, and the page where one order is compared, corrected and approved. */
import { money } from '../orders/check';
import type { Buyer, EntryLine, Point, Review, ReviewLine, Variant, WrittenLine } from '../orders/types';
import type { ActivityRow, Order, OrderRow, OrderStatus } from '../store/store';
import { escapeHtml as e, page } from './html';

const STATUS: Record<OrderStatus, [label: string, tone: string]> = {
  reading: ['Being read', ''],
  waiting: ['Waiting for you', 'warn'],
  creating: ['Being created', ''],
  unknown: ['Needs checking', 'bad'],
  created: ['Draft created', 'good'],
  rejected: ['Rejected', ''],
  not_order: ['Not an order', ''],
};

const tag = (label: string, tone = '') => `<span class="tag ${tone}">${e(label)}</span>`;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const notice = (message?: string) => (message ? `<div class="done" role="status"><p>${e(message)}</p></div>` : '');
const clock = (timeZone: string) => {
  const format = new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (at: number | string) => format.format(new Date(at));
};
const form = (action: string, csrf: string, content: string) =>
  `<form method="post" action="${action}"><input type="hidden" name="csrf" value="${e(csrf)}">${content}</form>`;

export interface ListView {
  businessName: string;
  email: string;
  csrf: string;
  timeZone: string;
  createEnabled: boolean;
  open: OrderRow[];
  reading: OrderRow[];
  decided: OrderRow[];
  notOrders: OrderRow[];
  activity: ActivityRow[];
  message?: string;
}

export function listPage(view: ListView): string {
  const time = clock(view.timeZone);
  const row = (o: OrderRow) => {
    const status = o.status === 'waiting' ? (o.stops ? tag('Needs a correction', 'bad') : o.checks ? tag(`${plural(o.checks, 'point')} to check`, 'warn') : o.total === null ? tag('Needs a person', 'bad') : tag('Ready to approve', 'good')) : tag(...STATUS[o.status]);
    const what = [o.poNumber ? `PO ${o.poNumber}` : '', o.draftName ? `draft ${o.draftName}` : '', o.subject].filter(Boolean).join(' - ');
    return `<a href="/orders/${o.id}"><span class="row"><span class="who">${e(o.buyer ?? o.sender)}</span>${status}</span><span class="num">${o.total !== null && o.currency && o.status !== 'not_order' ? money(o.total, o.currency) : ''}</span>
<p class="soft">${e(what || 'No subject')}</p><span class="num soft">${time(o.received)}</span></a>`;
  };
  const rows = (list: OrderRow[]) => `<div class="card rows">${list.map(row).join('')}</div>`;
  const log = view.activity.map((a) => `<p class="small"><span class="soft">${time(a.at)}</span> ${e(a.who)}: ${e(a.action)}</p>`).join('');
  return page(
    `Orders (${view.open.length})`,
    `<div class="top"><div><h1>${e(view.businessName)} orders</h1><p class="soft small">Signed in as ${e(view.email)}</p></div>
${form('/logout', view.csrf, '<button>Sign out</button>')}</div>
${notice(view.message)}${view.createEnabled ? '' : '<div class="note"><p>Creating draft orders is switched off on this server (CREATE_ENABLED). You can look and correct, but not approve.</p></div>'}
<h2>Waiting for you</h2>${view.open.length ? rows(view.open) : '<div class="card"><p>Nothing is waiting. Orders that arrive by email show up here.</p></div>'}
${view.reading.length ? `<h2>Being read</h2>${rows(view.reading)}` : ''}${view.decided.length ? `<h2>Decided</h2>${rows(view.decided)}` : ''}
${view.notOrders.length ? `<details><summary>Emails that are not orders (${view.notOrders.length})</summary>${rows(view.notOrders)}</details>` : ''}
${log ? `<details><summary>Activity</summary><div class="card">${log}</div></details>` : ''}`,
    { refresh: '/orders' },
  );
}

export interface OrderView {
  csrf: string;
  timeZone: string;
  createEnabled: boolean;
  /** The store's name in Shopify addresses. */
  storeHandle: string;
  order: Order;
  /** A CSV file's text, by file id. */
  tables: Map<number, string>;
  message?: string;
}

export function orderPage(view: OrderView): string {
  const { order } = view;
  const title = order.entry?.poNumber ? `PO ${order.entry.poNumber}` : order.email.subject || 'Order without a number';
  return page(
    title,
    `<p class="small"><a href="/orders">Back to all orders</a></p>
<div class="row"><h1>${e(title)}</h1>${tag(...STATUS[order.status])}</div>
${notice(view.message)}${order.note ? `<div class="note"><p>${e(order.note)}</p></div>` : ''}
<div class="sides"><section class="original" aria-label="The original order">${original(view)}</section>
<section aria-label="The draft order">${proposal(view)}</section></div>`,
    { width: 'wide', ...(order.status === 'reading' || order.status === 'creating' ? { refresh: `/orders/${order.id}` } : {}) },
  );
}

function original({ order, timeZone, tables }: OrderView): string {
  const { email } = order;
  const from = email.from ? `${email.from.name ? `${e(email.from.name)} ` : ''}<span class="soft">${e(email.from.address)}</span>` : 'Not clear';
  const known = order.review?.buyer ? (order.review.sender === 'known' ? tag('Known for this customer', email.isVerified ? 'good' : '') : tag('Not known for this customer', 'bad')) : '';
  const files = order.files
    .map((file) => {
      const href = `/orders/${order.id}/files/${file.id}`;
      const name = `<strong>${e(file.name)}</strong>`;
      if (file.problem) return `<div class="mail">${name} <span class="soft">not read, ${e(file.problem)}</span></div>`;
      if (file.kind === 'csv') return `<div class="mail">${name}</div><pre class="mail">${e(tables.get(file.id) ?? '')}</pre>`;
      return `<div class="mail">${name} <a href="${href}" target="_blank" rel="noopener">Open the PDF</a></div><iframe src="${href}#navpanes=0&amp;view=FitH" title="${e(file.name)}"></iframe>`;
    })
    .join('');
  return `<div class="card"><div class="row"><h3>The original</h3>${email.isVerified ? tag('Verified sender', 'good') : tag('Sender not verified', 'bad')}${known}</div>
<dl class="small" style="margin-top:12px"><dt>From</dt><dd>${from}</dd><dt>Subject</dt><dd>${e(email.subject || 'None')}</dd><dt>Received</dt><dd>${clock(timeZone)(email.receivedAt)}</dd>${order.reading?.summary ? `<dt>Claude's note</dt><dd>${e(order.reading.summary)}</dd>` : ''}</dl>
${files}${email.text.trim() ? `<div class="mail small">${e(email.text.trim())}</div>` : '<p class="soft small">The email itself has no text.</p>'}</div>`;
}

function proposal(view: OrderView): string {
  const { order, csrf } = view;
  const at = `/orders/${order.id}`;
  const button = (value: string, label: string, primary = false) => `<button name="do" value="${value}"${primary ? ' class="primary"' : ''}>${label}</button>`;
  const small = (content: string) => form(at, csrf, `<input type="hidden" name="version" value="${order.version}"><div class="actions">${content}</div>`);
  const asApproved = order.entry && order.review ? `<div class="card">${approvedLines(order, order.review)}</div>` : '';
  switch (order.status) {
    case 'reading':
      return '<div class="card"><p>Claude has not read this yet. The page refreshes by itself.</p></div>';
    case 'creating':
      return `<div class="card"><p>The draft order is being created in Shopify. The page refreshes by itself.</p></div>${asApproved}`;
    case 'created': {
      const link = order.draftId ? `<p><a href="https://admin.shopify.com/store/${e(view.storeHandle)}/draft_orders/${e(order.draftId.split('/').at(-1)!)}" target="_blank" rel="noopener">Open draft order ${e(order.draftName ?? '')} in Shopify</a></p>` : '';
      return `<div class="card"><p>${order.draftName ? `Draft order ${e(order.draftName)} was` : 'The draft order was'} approved by ${e(order.decidedBy ?? '')}. Nothing was charged and no invoice was sent.</p>${link}</div>${asApproved}`;
    }
    case 'unknown':
      return `<div class="card"><div class="stop"><p><strong>This draft order may or may not be in Shopify.</strong></p><p>It is not sent again by itself, because that could create a second one. Look under Orders, Drafts in Shopify for one with the tag <strong>${e(order.ref)}</strong>.</p></div>
${small(`${button('look', 'Look in Shopify again', true)}${button('found', 'It is there')}${button('missing', 'It is not there')}`)}</div>${asApproved}`;
    case 'rejected':
    case 'not_order':
      return `<div class="card"><p>${order.status === 'rejected' ? `Rejected by ${e(order.decidedBy ?? '')}. Nothing was created.` : 'Claude says this email is not an order, so nothing was prepared.'}</p>${small(button('reopen', order.status === 'rejected' ? 'Bring it back' : 'Treat it as an order'))}</div>`;
    default:
      return editor(view);
  }
}

function approvedLines(order: Order, review: Review): string {
  const rows = order.entry!.lines.flatMap((line, i) => {
    const { variant, unitPrice } = review.lines[i];
    if (line.leftOut || !variant || unitPrice === null) return [];
    return [`<tr><td>${e(variant.name)}<br><span class="soft small">${e(variant.sku)}</span></td><td class="num">${line.quantity}</td><td class="num">${money(unitPrice, review.currency)}</td></tr>`];
  });
  return `<h3>${e(review.buyer?.name ?? '')}</h3><table style="margin:12px 0"><tr><th>Product</th><th class="num">Quantity</th><th class="num">Price</th></tr>${rows.join('')}</table>
<p class="sum"><span>Total before tax and shipping</span><span>${money(review.total, review.currency)}</span></p>`;
}

function pointList(points: Point[]): string {
  const block = (level: Point['level']) => {
    const list = points.filter((p) => p.level === level);
    if (!list.length) return '';
    const text = (p: Point) => `${e(p.text)}${p.order ? ` <a href="/orders/${p.order}">See it</a>` : ''}`;
    return `<div class="${level === 'stop' ? 'stop' : 'note'}">${list.length === 1 ? `<p>${text(list[0])}</p>` : `<ul>${list.map((p) => `<li>${text(p)}</li>`).join('')}</ul>`}</div>`;
  };
  return block('stop') + block('check');
}

const input = (name: string, label: string, value: string, width: string, more = '') =>
  `<label class="${width}"><span>${label}</span><input name="${name}" value="${e(value)}" ${more}></label>`;
const option = (value: string, label: string, isSelected: boolean) => `<option value="${e(value)}"${isSelected ? ' selected' : ''}>${e(label)}</option>`;

function editor({ order, csrf, createEnabled }: OrderView): string {
  const entry = order.entry!;
  const { review } = order;
  const points = review?.points ?? [];
  const general = points.filter((p) => p.line === null);
  const stops = points.filter((p) => p.level === 'stop').length;
  const checks = points.filter((p) => p.level === 'check').length;
  const isRepeat = points.some((p) => p.isRepeat);

  const buyers = review?.buyerOptions ?? [];
  const label = (b: Buyer) => [b.name, b.detail, b.email].filter(Boolean).join(', ');
  const buyer = `${review?.buyer && buyers.length === 1 ? `<p>${e(label(review.buyer))}</p>` : ''}
<div class="fields">${
    buyers.length > 1 || (buyers.length === 1 && !review?.buyer)
      ? `<label><span>Customer in Shopify</span><select name="buyer">${option('', 'Choose the customer', !review?.buyer)}${buyers.map((b) => option(b.key, label(b), b.key === review?.buyer?.key)).join('')}</select></label>`
      : ''
  }${input('buyerEmail', review?.buyer ? 'Someone else? Type their email address' : buyers.length ? 'Not in the list? Type their email address' : "Customer's email address in Shopify", entry.buyerEmail, '', 'type="email" autocomplete="off"')}</div>`;

  const ship = entry.shipTo;
  const isBlocked = !createEnabled || !review || stops > 0;
  const approve = isBlocked
    ? `<p class="soft">${!createEnabled ? 'Approving is switched off on this server.' : !review ? 'This has to be compared with Shopify before it can be approved.' : `Fix ${stops === 1 ? 'the red point' : `the ${stops} red points`}, then save and check again.`}</p>`
    : `${checks ? `<label class="tick"><input type="checkbox" name="confirm" value="yes">I checked the ${checks === 1 ? 'yellow point' : `${checks} yellow points`} and want this draft order.</label>` : ''}
<div class="actions"><button class="primary" name="do" value="approve">${isRepeat ? 'Not a repeat: create draft order' : 'Approve and create draft order'}</button></div>`;

  return form(
    `/orders/${order.id}`,
    csrf,
    `<button class="default" name="do" value="save" tabindex="-1" aria-hidden="true">Save</button><input type="hidden" name="version" value="${order.version}">
${pointList(general)}
<div class="card"><h3>Customer</h3>${buyer}</div>
<div class="card"><h3>Lines</h3>${entry.lines.map((line, i) => lineEditor(line, review?.lines[i] ?? null, points.filter((p) => p.line === line.id), review?.currency ?? 'USD')).join('')}
<div class="line"><p class="soft small">Add a line that is missing</p><div class="fields">${input('sku-new', 'SKU', '', 'half', 'autocomplete="off"')}${input('quantity-new', 'Quantity', '', 'half', 'inputmode="numeric" autocomplete="off"')}</div></div>
${review ? `<p class="sum"><span>Total before tax and shipping</span><span>${money(review.total, review.currency)}</span></p>` : ''}</div>
<div class="card"><h3>Details</h3><div class="fields">${input('poNumber', 'PO number', entry.poNumber, 'half', 'maxlength="60" autocomplete="off"')}${input('requestedDate', 'Requested date', entry.requestedDate, 'half', 'type="date"')}
${input('ship-name', 'Ship to', ship.name, '', 'maxlength="120" autocomplete="off"')}${input('ship-address1', 'Address', ship.address1, 'half', 'maxlength="200" autocomplete="off"')}${input('ship-address2', 'Suite, floor', ship.address2, 'half', 'maxlength="200" autocomplete="off"')}
${input('ship-city', 'City', ship.city, 'half', 'maxlength="100" autocomplete="off"')}${input('ship-provinceCode', 'State code', ship.provinceCode, 'half', 'maxlength="10" placeholder="IL" autocomplete="off"')}${input('ship-zip', 'ZIP code', ship.zip, 'half', 'maxlength="20" autocomplete="off"')}${input('ship-countryCode', 'Country code', ship.countryCode, 'half', 'maxlength="2" pattern="[A-Za-z]{2}" placeholder="US" autocomplete="off"')}
<label><span>Note on the draft order</span><textarea name="note" maxlength="1000">${e(entry.note)}</textarea></label></div></div>
<div class="card">${approve}<div class="actions"><button name="do" value="save">Save and check again</button><button name="do" value="reject">Reject</button></div></div>`,
  );
}

function lineEditor(line: EntryLine, checked: ReviewLine | null, points: Point[], currency: string): string {
  const { variant = null, candidates = [], shopifyPrice = null, orderPrice = null, unitPrice = null } = checked ?? {};
  const id = line.id;
  const pick = candidates.length
    ? `<label><span>Which product is meant?</span><select name="variant-${id}">${option('', 'Choose a product', true)}${candidates.map((c) => option(c.id, describe(c), false)).join('')}</select></label>`
    : '';
  const prices =
    variant && shopifyPrice !== null && orderPrice !== null && orderPrice !== shopifyPrice
      ? `<label class="third"><span>Price</span><select name="price-${id}">${option('shopify', `${money(shopifyPrice, currency)} Shopify`, line.price === 'shopify')}${option('order', `${money(orderPrice, currency)} on order`, line.price === 'order')}</select></label>`
      : '';
  const total = unitPrice !== null && line.quantity !== null && !line.leftOut ? money((Math.round(unitPrice * 100) * line.quantity) / 100, currency) : '';
  return `<div class="line${line.leftOut ? ' out' : ''}"><div class="row"><strong>${variant ? e(variant.name) : line.leftOut ? 'Left out' : 'No product matched yet'}</strong><span class="num">${total}</span></div>
<p class="soft small">${line.written ? `On the order: ${e(asWritten(line.written, currency))}` : 'Added by a person'}</p>
${line.leftOut ? '' : pointList(points)}<div class="fields">${pick}${input(`sku-${id}`, candidates.length ? 'Or type the SKU' : 'SKU', line.sku, prices ? 'third' : 'half', 'maxlength="100" autocomplete="off"')}${input(`quantity-${id}`, 'Quantity', line.quantity === null ? '' : String(line.quantity), prices ? 'third' : 'half', 'inputmode="numeric" autocomplete="off"')}${prices}</div>
<div class="row"><label class="tick small"><input type="checkbox" name="out-${id}" value="yes"${line.leftOut ? ' checked' : ''}>Leave this line out</label><span class="soft small">${unitPrice !== null && !prices ? `${money(unitPrice, currency)} each` : ''}${variant && variant.stock !== null ? `${prices ? '' : ', '}${Math.max(0, variant.stock).toLocaleString('en-US')} in stock` : ''}</span></div></div>`;
}

const describe = (v: Variant) => `${v.name} (${v.sku || 'no SKU'}), ${money(v.price, v.currency)}${v.isActive ? '' : ', not active'}`;

function asWritten(w: WrittenLine, currency: string): string {
  const item = [w.sku || 'no item number', w.description ? `"${w.description}"` : ''].filter(Boolean).join(' ');
  const quantity = w.quantity === null ? 'no quantity' : `${w.quantity.toLocaleString('en-US')}${w.unit ? ` ${w.unit}` : ''}`;
  return `${item}, ${quantity}, ${w.unitPrice === null ? 'no price' : money(w.unitPrice, currency)}`;
}
