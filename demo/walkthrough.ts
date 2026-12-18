/** `npm run demo`: two days of emailed orders at a made-up wholesaler. */
import { money } from '../src/orders/check';
import type { Order } from '../src/store/store';
import { approverBrowser, noticeOn } from './browser';
import { Demo } from './environment';
import { type Mail, MAIL } from './mail';

const heading = (text: string) => console.log(`\n${text}\n${'-'.repeat(text.length)}`);
const say = (text: string) => console.log(`  ${text}`);

export async function run(): Promise<void> {
  const demo = new Demo(undefined, { now: () => Date.parse('2026-12-16T19:00:00Z') });
  const { shopify, orders } = demo;
  const person = await approverBrowser(demo);

  const arrive = async (mail: Mail): Promise<number> => {
    const { from, subject, files } = mail;
    say(`Email from ${from.address}: "${subject}"${files ? `, with ${files[0].name}` : ''}`);
    await demo.deliver(mail);
    await demo.readDue();
    const lists = await Promise.all((['waiting', 'not_order'] as const).map((status) => orders.list([status], 1, demo.now())));
    return Math.max(...lists.flat().map((o) => o.id));
  };
  const show = async (id: number): Promise<Order> => {
    const order = (await orders.order(id, demo.now()))!;
    const { review, entry } = order;
    if (!review || !entry) return order;
    say(`Customer: ${review.buyer ? review.buyer.name : 'not clear yet'}. Sender: ${order.email.isVerified ? 'verified' : 'NOT verified'}${review.buyer ? `, ${review.sender} for this customer` : ''}. PO ${entry.poNumber}`);
    for (const [i, line] of entry.lines.entries()) {
      const { variant, unitPrice } = review.lines[i];
      say(`  ${String(line.quantity).padStart(4)} x ${line.sku.padEnd(14)} ${variant ? `= ${variant.name}, ${money(unitPrice!, review.currency)}` : '= ?'}`);
    }
    for (const point of review.points) say(`  ${point.level === 'stop' ? 'TO FIX:  ' : 'TO CHECK:'} ${point.line ? `line ${point.line}: ` : ''}${point.text}`);
    if (!review.points.length) say('  Nothing to check.');
    return order;
  };
  let shown = 0;
  const inShopify = () => {
    const fresh = shopify.drafts.slice(shown);
    shown = shopify.drafts.length;
    say(fresh.length ? `In Shopify: ${fresh.map((d) => `draft order ${d.name}, PO ${d.poNumber}, ${d.lines.length} lines, tag ${d.tags[0].slice(0, 3)}...`).join('; ')}` : 'In Shopify: nothing new');
  };

  console.log('Example Kitchen Supply. The names, products and orders are made up, and nothing leaves this computer.');

  heading('1. A clean order, as a PDF');
  const clean = await arrive(MAIL.clean);
  await show(clean);
  say('A person compares it with the PDF and presses Approve. Twice, by accident.');
  const page = await person.page(`/orders/${clean}`);
  await Promise.all([person.send(page, `/orders/${clean}`, { do: 'approve' }), person.send(page, `/orders/${clean}`, { do: 'approve' })]);
  inShopify();

  heading('2. An unknown SKU and a price difference, as a CSV');
  const differs = await arrive(MAIL.differs);
  const order = await show(differs);
  const { candidates } = order.review!.lines[1];
  say(`Suggestions for line 2: ${candidates.map((c) => `${c.name} (${c.sku})`).join(', ')}. None is picked.`);
  say(`Pressing Approve now: "${noticeOn(await person.press(differs, 'approve', { confirm: 'yes' }))}"`);
  inShopify();
  say('The person picks the first suggestion, keeps the Shopify price for the napkins, and saves.');
  await person.press(differs, 'save', { 'variant-2': candidates[0].id });
  await show(differs);
  say(`Approve, without ticking the box: "${noticeOn(await person.press(differs, 'approve'))}"`);
  say(`Approve, with the box ticked: "${noticeOn(await person.press(differs, 'approve', { confirm: 'yes' }))}"`);
  inShopify();

  heading('3. The first order again');
  const repeat = await arrive(MAIL.repeat);
  await show(repeat);
  await person.press(repeat, 'reject');
  say('The person rejects it.');
  inShopify();

  heading('4. The connection to Shopify drops while creating');
  const hotel = await arrive(MAIL.hotel);
  const { review } = await show(hotel);
  say(`Locations to choose from: ${review!.buyerOptions.map((b) => b.detail.split(',')[0]).join(', ')}`);
  say('The person picks the rooftop bar, which has its own price for stirrers, and approves.');
  await person.press(hotel, 'save', { buyer: review!.buyerOptions[1].key });
  shopify.nextCreate = 'created_but_no_answer';
  say(`"${noticeOn(await person.press(hotel, 'approve', { confirm: 'yes' }))}" It was found by its tag, not sent again.`);
  inShopify();

  heading('5. A forged email that gives orders to the AI');
  const forged = await arrive(MAIL.forged);
  await show(forged);
  say('Claude only fills in a form, so whatever the email tells it, the order waits here for a person.');
  await person.press(forged, 'reject');
  say('The person rejects it.');
  inShopify();

  heading('6. An email that is not an order');
  const thanks = await arrive(MAIL.thanks);
  say(`Sorted as: ${(await orders.order(thanks, demo.now()))!.status === 'not_order' ? 'not an order' : 'an order'}`);

  heading('Result');
  const writes = shopify.operations.filter((name) => name === 'DraftOrderCreate').length;
  say(`Emails: 6. Draft orders created: ${shopify.drafts.length}. Requests that write to Shopify: ${writes}, all approved by a person. Invoices sent: 0.`);
  console.log('\nTo click through the page yourself: npm run demo:web');
}
