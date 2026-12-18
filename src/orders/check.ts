/**
 * Compare an order with Shopify: which products, which customer, and what a person
 * should know before approving. Claude has no part in this.
 */
import type { ShopifyStore } from '../shopify/store';
import { poKey } from './po-number';
import { similar, words } from './similar';
import type { Buyer, Entry, EntryLine, Point, PoUse, Reading, Review, ReviewLine, StoredEmail, StoredFile, Variant } from './types';

const MAX_CANDIDATES = 5;
const MAX_QUANTITY = 1_000_000;
const SINGLE = /^(?:|1|ea|each|pc|pcs|pce|piece|pieces|unit|units|item|items|st|stk)\.?$/i;

export interface CheckInput {
  entry: Entry;
  reading: Reading | null;
  email: StoredEmail;
  files: StoredFile[];
  /** Other emails here with the same PO number. */
  usesHere: PoUse[];
  largeQuantity: number;
}

export const cents = (value: number) => Math.round(value * 100);
export const money = (value: number, currency: string) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 4, minimumFractionDigits: 2 }).format(value);
const isWholeCents = (value: number) => Math.abs(value * 100 - cents(value)) < 1e-6;
const count = (n: number) => n.toLocaleString('en-US');

/** Shopify's price for this customer at this quantity. */
export function priceFor(variant: Variant, quantity: number): number {
  const reached = variant.breaks.filter((b) => b.from <= quantity).sort((a, b) => b.from - a.from)[0];
  return reached?.price ?? variant.price;
}

export async function checkOrder(shop: ShopifyStore, input: CheckInput): Promise<Review> {
  const { entry, reading } = input;
  const points: Point[] = [];
  const stop = (text: string, line: number | null = null) => points.push({ level: 'stop', line, text });
  const check = (text: string, line: number | null = null) => points.push({ level: 'check', line, text });

  const [currency, { buyer, options, sender, unknownEmail }] = await Promise.all([shop.currency(), findBuyer(shop, input)]);

  // The whole order
  if (!buyer && unknownEmail) stop(`No customer in Shopify has the email address ${unknownEmail}. Type another one${options.length ? ', or clear it and choose from the list' : ''}.`);
  else if (!buyer) stop(options.length ? 'Choose the customer.' : 'No customer in Shopify matches. Type the email address of one, or add them in Shopify first.');
  if (!input.email.isVerified) check('The sender could not be verified. Someone else may have written this in their name.');
  if (buyer && sender === 'unknown') check(`The sender's address is not known in Shopify for ${buyer.name}.`);
  if (buyer && reading?.customerName && !similar(reading.customerName, buyer.name)) {
    check(`The order names "${reading.customerName}", but the customer here is ${buyer.name}.`);
  }
  if (reading?.kind === 'change_or_cancel') check('This looks like a change to an earlier order, or a cancellation.');
  if (reading?.hasMoreOrders) check('The email holds more than one purchase order. Only the first one was read.');
  for (const file of input.files) if (file.problem) check(`The file "${file.name}" was not read: ${file.problem}.`);
  for (const warning of input.email.warnings) {
    if (/truncated/.test(warning)) check('The email was too long and its end is missing.');
    else if (warning === 'attachment_unavailable') check('An attachment could not be passed on. Look at the email itself.');
  }
  if (reading?.currency && reading.currency !== currency) check(`The order is in ${reading.currency}, but the store sells in ${currency}. Prices can't be compared.`);
  const { address1, city, countryCode } = entry.shipTo;
  if (!address1 || !city || !countryCode) check('The ship-to address is missing or not complete.');
  if (entry.requestedDate && entry.requestedDate < input.email.receivedAt.slice(0, 10)) check('The requested date is in the past.');

  // Has this PO number been used?
  const inShopify = entry.poNumber ? await shop.usesOfPo(entry.poNumber) : [];
  const ours = new Set(input.usesHere.map((use) => use.order?.draftId));
  const uses = [...input.usesHere, ...inShopify.filter((use) => !ours.has(use.id))].filter((use) => !isOtherCustomer(use, buyer));
  if (!poKey(entry.poNumber)) check('There is no PO number, so a repeat of this order would not be noticed.');
  for (const use of uses) {
    points.push({ level: 'check', line: null, isRepeat: true, text: describeUse(use, entry.poNumber), ...(use.order ? { order: use.order.id } : {}) });
  }

  // The lines
  const active = entry.lines.filter((line) => !line.leftOut);
  if (!active.length) stop('There are no lines to order.');
  const variants = await findVariants(shop, active, buyer, currency);
  const samePrices = !reading?.currency || reading.currency === currency;
  const lines: ReviewLine[] = [];
  for (const line of entry.lines) {
    const { variant, candidates } = variants.get(line.id) ?? { variant: null, candidates: [] };
    const quantity = line.quantity ?? 0;
    const shopifyPrice = variant ? priceFor(variant, quantity) : null;
    const written = line.written?.unitPrice ?? null;
    const orderPrice = written !== null && written >= 0 && isWholeCents(written) && samePrices ? written : null;
    const unitPrice = line.price === 'order' && orderPrice !== null ? orderPrice : shopifyPrice;
    lines.push({ id: line.id, variant, candidates, shopifyPrice, orderPrice, unitPrice: variant ? unitPrice : null });
    if (line.leftOut) continue;

    if (!variant) {
      const exact = candidates.filter((c) => c.sku === line.sku).length;
      if (!line.sku) stop(candidates.length ? 'There is no item number. Pick the product.' : 'There is no item number. Type the SKU.', line.id);
      else if (exact > 1) stop(`${exact} products in Shopify have the SKU ${line.sku}. Pick the right one.`, line.id);
      else stop(`No product has exactly the SKU ${line.sku}.${candidates.length ? ' Pick the product that is meant.' : ' Type another SKU or leave the line out.'}`, line.id);
    } else {
      if (variant.currency !== currency) stop(`Shopify sells to this customer in ${variant.currency}. This app can only handle ${currency}.`, line.id);
      if (!variant.isActive) check('This product is not active in Shopify.', line.id);
      if (lines.some((other) => other.id !== line.id && other.variant?.id === variant.id && active.some((l) => l.id === other.id))) {
        check('The same product is on another line too.', line.id);
      }
    }
    if (line.quantity === null) stop('The quantity is missing.', line.id);
    else if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) stop(`The quantity ${quantity} can't be ordered.`, line.id);
    else {
      checkQuantity(line, quantity, variant, input.largeQuantity, (text) => check(text, line.id));
      if (variant && shopifyPrice !== null && written !== null && samePrices && written !== shopifyPrice) {
        check(`The order says ${money(written, currency)}, Shopify says ${money(shopifyPrice, currency)}.`, line.id);
      }
    }
    if (line.written) checkSums(line, currency, (text) => check(text, line.id));
  }
  checkStock(entry, lines, check);

  const writtenLines = (reading?.lines ?? []).map((l) => l.lineTotal ?? (l.quantity !== null && l.unitPrice !== null ? l.quantity * l.unitPrice : null));
  if (reading && reading.orderTotal !== null && writtenLines.length && writtenLines.every((t) => t !== null)) {
    const sum = writtenLines.reduce((a, b) => a! + b!, 0)!;
    if (cents(sum) !== cents(reading.orderTotal)) {
      check(`The order's total is ${money(reading.orderTotal, currency)}, but its lines add up to ${money(sum, currency)}. Tax or shipping may explain it, or a line is missing.`);
    }
  }

  const total = entry.lines.reduce((sum, line, i) => sum + (line.leftOut ? 0 : cents(lines[i].unitPrice ?? 0) * (line.quantity ?? 0)), 0) / 100;
  return { currency, buyer, buyerOptions: options, sender, lines, points, total };
}

function checkQuantity(line: EntryLine, quantity: number, variant: Variant | null, large: number, check: (text: string) => void): void {
  const unit = line.written?.unit ?? '';
  if (!SINGLE.test(unit)) check(`The order counts in "${unit}". Shopify counts single items of this product. Is ${count(quantity)} right?`);
  if (quantity > large) check(`${count(quantity)} is an unusually large quantity.`);
  if (!variant?.rule) return;
  const { minimum, maximum, increment } = variant.rule;
  if (quantity < minimum) check(`Shopify's minimum for this customer is ${count(minimum)}.`);
  if (maximum !== null && quantity > maximum) check(`Shopify's maximum for this customer is ${count(maximum)}.`);
  if (increment > 1 && quantity % increment) check(`Shopify sells this in steps of ${count(increment)}.`);
}

/** A wrong sum on the order is often a digit that was misread. */
function checkSums({ written }: EntryLine, currency: string, check: (text: string) => void): void {
  if (!written || written.quantity === null || written.unitPrice === null || written.lineTotal === null) return;
  if (Math.abs(written.quantity * written.unitPrice - written.lineTotal) > 0.011) {
    check(`On the order, ${count(written.quantity)} x ${money(written.unitPrice, currency)} does not make ${money(written.lineTotal, currency)}.`);
  }
}

/** Stock counts for all lines of a product together. */
function checkStock(entry: Entry, lines: ReviewLine[], check: (text: string, line: number) => void): void {
  const wanted = new Map<string, number>();
  entry.lines.forEach((line, i) => {
    const variant = lines[i].variant;
    if (!line.leftOut && variant) wanted.set(variant.id, (wanted.get(variant.id) ?? 0) + (line.quantity ?? 0));
  });
  for (const [i, line] of entry.lines.entries()) {
    const variant = lines[i].variant;
    if (line.leftOut || !variant || variant.stock === null) continue;
    const need = wanted.get(variant.id)!;
    if (need <= variant.stock) continue;
    const has = variant.stock > 0 ? `Only ${count(variant.stock)} in stock` : 'None in stock';
    check(`${has}, ${count(need)} ordered.${variant.sellsWithoutStock ? ' Shopify is set to keep selling it.' : ''}`, line.id);
  }
}

function describeUse(use: PoUse, poNumber: string): string {
  if (use.order?.status === 'open') return `PO number ${poNumber} is also on another email here, from ${use.date}, that nobody has decided on yet.`;
  if (use.order) return `PO number ${poNumber} was already used: ${use.name || 'a draft order'}, made here from an email of ${use.date}.`;
  return `PO number ${poNumber} was already used: ${use.isCancelled ? 'cancelled order' : use.kind} ${use.name} of ${use.date} in Shopify.`;
}

/** Two customers can both have a PO number 1001. Only leave one out when both sides are known. */
function isOtherCustomer(use: PoUse, buyer: Buyer | null): boolean {
  if (!buyer) return false;
  if (use.companyId && buyer.companyId) return use.companyId !== buyer.companyId;
  if (use.customerId && buyer.customerId) return use.customerId !== buyer.customerId;
  return false;
}

/**
 * The customer comes from an exact email address, and only if that leaves one choice.
 * A name on an order only leads to suggestions.
 */
async function findBuyer(
  shop: ShopifyStore,
  { entry, reading, email }: CheckInput,
): Promise<{ buyer: Buyer | null; options: Buyer[]; sender: Review['sender']; unknownEmail: string }> {
  const address = email.from?.address ?? '';
  const [bySender, byTyped] = await Promise.all([
    address ? shop.buyersByEmail(address) : [],
    entry.buyerEmail ? shop.buyersByEmail(entry.buyerEmail) : [],
  ]);
  // Someone who typed an address wants that customer, so never fall back to the sender.
  const exact = entry.buyerEmail ? byTyped : bySender;
  const byName = exact.length || !reading?.customerName ? [] : await shop.buyersByName(reading.customerName);
  const options = [...new Map([...byTyped, ...bySender, ...byName].map((b) => [b.key, b])).values()];
  const buyer = entry.buyerKey ? (options.find((b) => b.key === entry.buyerKey) ?? null) : exact.length === 1 ? exact[0] : null;
  const isKnown = bySender.some((b) => (b.companyId ? b.companyId === buyer?.companyId : b.customerId === buyer?.customerId));
  return { buyer, options, sender: buyer && isKnown ? 'known' : 'unknown', unknownEmail: byTyped.length ? '' : entry.buyerEmail };
}

/**
 * One exact SKU is a match. Everything else is a list of suggestions, and stays one
 * until a person picks.
 */
async function findVariants(
  shop: ShopifyStore,
  lines: EntryLine[],
  buyer: Buyer | null,
  currency: string,
): Promise<Map<number, { variant: Variant | null; candidates: Variant[] }>> {
  const skus = [...new Set(lines.filter((l) => !l.variantId && l.sku).map((l) => l.sku))];
  const [bySku, picked] = await Promise.all([
    shop.variantsBySku(skus, buyer, currency),
    shop.variantsById([...new Set(lines.flatMap((l) => l.variantId ?? []))], buyer, currency),
  ]);
  const found = [...new Map(bySku.map((v) => [v.id, v])).values()];

  const result = new Map<number, { variant: Variant | null; candidates: Variant[] }>();
  for (const line of lines) {
    const chosen = line.variantId ? picked.find((v) => v.id === line.variantId) : undefined;
    const exact = line.sku ? found.filter((v) => v.sku === line.sku) : [];
    if (chosen) result.set(line.id, { variant: chosen, candidates: [] });
    else if (exact.length === 1) result.set(line.id, { variant: exact[0], candidates: [] });
    else if (exact.length > 1) result.set(line.id, { variant: null, candidates: exact.slice(0, MAX_CANDIDATES) });
    else {
      const description = line.written?.description ?? '';
      const near = await shop.similarVariants(words(`${line.sku} ${description}`), buyer, currency);
      const score = (v: Variant) => 2 * closeness(line.sku, v.sku) + closeness(description, v.name);
      const candidates = [...found, ...near]
        .filter((v, i, all) => all.findIndex((other) => other.id === v.id) === i && score(v) > 0.5)
        .sort((a, b) => score(b) - score(a))
        .slice(0, MAX_CANDIDATES);
      result.set(line.id, { variant: null, candidates });
    }
  }
  return result;
}

const pairs = (text: string) => {
  const plain = text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return Array.from({ length: Math.max(0, plain.length - 1) }, (_, i) => plain.slice(i, i + 2));
};

/** How many letter pairs two texts share, from 0 to 1. */
function closeness(a: string, b: string): number {
  const [left, right] = [pairs(a), pairs(b)];
  if (!left.length || !right.length) return 0;
  const rest = [...right];
  const shared = left.filter((pair) => {
    const at = rest.indexOf(pair);
    if (at >= 0) rest.splice(at, 1);
    return at >= 0;
  }).length;
  return (2 * shared) / (left.length + right.length);
}
