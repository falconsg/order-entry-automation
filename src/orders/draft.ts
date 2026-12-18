/** The draft order that goes to Shopify, and how the saved one is compared with it. */
import type { SavedDraft } from '../shopify/store';
import { cents, money } from './check';
import type { Entry, Review, StoredEmail } from './types';

interface DraftLine {
  variantId: string;
  quantity: number;
  unitPrice: number;
  isOverride: boolean;
}

export function draftLines(entry: Entry, review: Review): DraftLine[] {
  return entry.lines.flatMap((line, i) => {
    const { variant, unitPrice, shopifyPrice } = review.lines[i];
    if (line.leftOut || !variant || unitPrice === null || line.quantity === null) return [];
    return [{ variantId: variant.id, quantity: line.quantity, unitPrice, isOverride: unitPrice !== shopifyPrice }];
  });
}

const address = ({ shipTo }: Entry) => ({
  company: shipTo.name,
  address1: shipTo.address1,
  address2: shipTo.address2,
  city: shipTo.city,
  provinceCode: shipTo.provinceCode,
  zip: shipTo.zip,
  countryCode: shipTo.countryCode,
});

/** https://shopify.dev/docs/api/admin-graphql/2026-10/input-objects/DraftOrderInput */
export function draftInput(ref: string, entry: Entry, review: Review, email: StoredEmail): Record<string, unknown> {
  const buyer = review.buyer!;
  const filled = Object.fromEntries(Object.entries(address(entry)).filter(([, value]) => value));
  const source = `Order by email from ${email.from?.address ?? 'an unknown sender'}, received ${email.receivedAt.slice(0, 10)}. ${ref}`;
  return {
    purchasingEntity: buyer.companyId
      ? { purchasingCompany: { companyId: buyer.companyId, companyContactId: buyer.contactId, companyLocationId: buyer.locationId } }
      : { customerId: buyer.customerId },
    lineItems: draftLines(entry, review).map((line) => ({
      variantId: line.variantId,
      quantity: line.quantity,
      ...(line.isOverride ? { priceOverride: { amount: line.unitPrice.toFixed(2), currencyCode: review.currency } } : {}),
    })),
    ...(Object.keys(filled).length ? { shippingAddress: filled } : {}),
    ...(entry.poNumber ? { poNumber: entry.poNumber } : {}),
    ...(entry.requestedDate ? { customAttributes: [{ key: 'Requested date', value: entry.requestedDate }] } : {}),
    note: entry.note ? `${entry.note}\n\n${source}` : source,
    tags: [ref], // how a person or this app finds it again
    visibleToCustomer: false,
  };
}

/** What is different in Shopify from what was approved. Empty when all is well. */
export function differences(saved: SavedDraft, entry: Entry, review: Review): string[] {
  const wanted = draftLines(entry, review);
  const found = saved.lineItems.nodes;
  const result: string[] = [];
  if (found.length !== wanted.length) result.push(`it has ${found.length} lines instead of ${wanted.length}`);
  wanted.forEach((line, i) => {
    const other = found[i];
    if (!other) return;
    const price = Number(other.priceOverride?.amount ?? other.originalUnitPriceSet.shopMoney.amount);
    if (other.variant?.id !== line.variantId) result.push(`line ${i + 1} is another product`);
    else if (other.quantity !== line.quantity) result.push(`line ${i + 1} has quantity ${other.quantity} instead of ${line.quantity}`);
    else if (cents(price) !== cents(line.unitPrice)) {
      result.push(`line ${i + 1} costs ${money(price, review.currency)} instead of ${money(line.unitPrice, review.currency)}`);
    }
  });
  if ((saved.poNumber ?? '') !== entry.poNumber) result.push('the PO number is not the same');
  const buyer = review.buyer!;
  const { company, location } = saved.purchasingEntity ?? {};
  const isSameBuyer = buyer.companyId ? company?.id === buyer.companyId && location?.id === buyer.locationId : saved.customer?.id === buyer.customerId;
  if (!isSameBuyer) result.push('the customer is not the same');
  const plain = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, '').toUpperCase();
  const { countryCode, ...rest } = address(entry);
  const isSameAddress = Object.entries({ ...rest, countryCodeV2: countryCode }).every(
    ([name, value]) => !value || plain(saved.shippingAddress?.[name as keyof NonNullable<SavedDraft['shippingAddress']>]) === plain(value),
  );
  if (!isSameAddress) result.push('the ship-to address is not the same');
  return result;
}
