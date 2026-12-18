/** What this app asks Shopify, in this app's own terms. */
import type { Buyer, PoUse, Variant } from '../orders/types';
import { poKey } from '../orders/po-number';
import { type ShopifyClient, ShopifyError } from './client';
import * as q from './queries';

/** A value inside a search. https://shopify.dev/docs/api/usage/search-syntax */
const quoted = (value: string) => `"${value.replace(/[\\"]/g, '\\$&')}"`;
const SKUS_PER_SEARCH = 10;
const MAX_PAGES = 5;

type Nodes<T> = { nodes: T[] };
interface VariantNode {
  id: string;
  sku: string | null;
  displayName: string;
  price: string;
  inventoryQuantity: number | null;
  inventoryPolicy: 'DENY' | 'CONTINUE';
  inventoryItem: { tracked: boolean };
  product: { status: string };
  contextualPricing?: {
    price: { amount: string; currencyCode: string };
    quantityRule: { minimum: number; maximum: number | null; increment: number };
    quantityPriceBreaks: Nodes<{ minimumQuantity: number; price: { amount: string } }>;
  };
}
interface CustomerNode {
  id: string;
  displayName: string;
  defaultEmailAddress: { emailAddress: string } | null;
  companyContactProfiles?: { id: string; company: { id: string; name: string; locations: Nodes<{ id: string; name: string }> } }[];
}
interface CompanyNode {
  id: string;
  name: string;
  mainContact: { id: string } | null;
  locations: Nodes<{ id: string; name: string }>;
}
interface PurchaseNode {
  id: string;
  name: string;
  poNumber: string | null;
  createdAt: string;
  customer: { id: string } | null;
  purchasingEntity: { company?: { id: string } } | null;
}
export interface DraftNode extends PurchaseNode {
  status: 'OPEN' | 'INVOICE_SENT' | 'COMPLETED';
  tags: string[];
}

export interface CreatedDraft {
  id: string;
  name: string;
}
export interface SavedDraft extends CreatedDraft {
  poNumber: string | null;
  customer: { id: string } | null;
  purchasingEntity: { company?: { id: string }; location?: { id: string } } | null;
  shippingAddress: Record<'company' | 'address1' | 'address2' | 'city' | 'provinceCode' | 'zip' | 'countryCodeV2', string | null> | null;
  lineItems: Nodes<{
    quantity: number;
    variant: { id: string } | null;
    priceOverride: { amount: string } | null;
    originalUnitPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  }>;
}

const toVariant = (node: VariantNode, currency: string): Variant => ({
  id: node.id,
  sku: node.sku ?? '',
  name: node.displayName.replace(/ - Default Title$/, ''),
  price: Number(node.contextualPricing?.price.amount ?? node.price),
  currency: node.contextualPricing?.price.currencyCode ?? currency,
  breaks: (node.contextualPricing?.quantityPriceBreaks.nodes ?? []).map((b) => ({ from: b.minimumQuantity, price: Number(b.price.amount) })),
  rule: node.contextualPricing?.quantityRule ?? null,
  stock: node.inventoryItem.tracked ? (node.inventoryQuantity ?? 0) : null,
  sellsWithoutStock: node.inventoryPolicy === 'CONTINUE',
  isActive: node.product.status === 'ACTIVE',
});

export class ShopifyStore {
  constructor(
    private readonly client: ShopifyClient,
    private readonly b2b: boolean,
  ) {}

  async currency(): Promise<string> {
    return (await this.client.send<{ shop: { currencyCode: string } }>(q.SHOP)).shop.currencyCode;
  }

  /** Variants whose SKU contains one of these. Shopify's search is loose, so the caller compares them exactly. */
  async variantsBySku(skus: string[], buyer: Buyer | null, currency: string): Promise<Variant[]> {
    const found: Variant[] = [];
    for (let i = 0; i < skus.length; i += SKUS_PER_SEARCH) {
      const query = skus.slice(i, i + SKUS_PER_SEARCH).map((sku) => `sku:${quoted(sku)}`).join(' OR ');
      found.push(...(await this.searchVariants(query, buyer, currency, MAX_PAGES)));
    }
    return found;
  }

  /** A loose search for products that might be meant. `words` must be plain letters and digits. */
  async similarVariants(words: string[], buyer: Buyer | null, currency: string): Promise<Variant[]> {
    if (!words.length) return [];
    return this.searchVariants(words.map((word) => `${word}* OR sku:${word}*`).join(' OR '), buyer, currency, 1);
  }

  private async searchVariants(query: string, buyer: Buyer | null, currency: string, maxPages: number): Promise<Variant[]> {
    const found: Variant[] = [];
    let after: string | null = null;
    for (let page = 0; page < maxPages; page++) {
      const { productVariants }: { productVariants: Nodes<VariantNode> & { pageInfo: { hasNextPage: boolean; endCursor: string | null } } } =
        await this.client.send(q.FIND_VARIANTS, { query, after, ...this.context(buyer) });
      found.push(...productVariants.nodes.map((node) => toVariant(node, currency)));
      if (!productVariants.pageInfo.hasNextPage) return found;
      after = productVariants.pageInfo.endCursor;
    }
    // Never act as if a search was complete when it was not.
    if (maxPages > 1) throw new ShopifyError('Shopify returned too many products for these SKUs', true);
    return found;
  }

  async variantsById(ids: string[], buyer: Buyer | null, currency: string): Promise<Variant[]> {
    if (!ids.length) return [];
    const { nodes } = await this.client.send<{ nodes: (VariantNode | null)[] }>(q.VARIANTS_BY_ID, { ids, ...this.context(buyer) });
    return nodes.filter((node): node is VariantNode => Boolean(node?.displayName)).map((node) => toVariant(node, currency));
  }

  private context = (buyer: Buyer | null) => ({ location: buyer?.locationId ?? null, company: Boolean(buyer?.locationId) });

  /** The customer with exactly this address: one entry per company location they can order for, or just themselves. */
  async buyersByEmail(email: string): Promise<Buyer[]> {
    const { customers } = await this.client.send<{ customers: Nodes<CustomerNode> }>(q.CUSTOMERS, { query: `email:${quoted(email)}`, b2b: this.b2b });
    return customers.nodes.filter((c) => c.defaultEmailAddress?.emailAddress.toLowerCase() === email.toLowerCase()).flatMap(fromCustomer);
  }

  /** Customers and companies with a similar name. Suggestions only. */
  async buyersByName(name: string): Promise<Buyer[]> {
    const query = quoted(name);
    const [{ customers }, companies] = await Promise.all([
      this.client.send<{ customers: Nodes<CustomerNode> }>(q.CUSTOMERS, { query, b2b: this.b2b }),
      this.b2b ? this.client.send<{ companies: Nodes<CompanyNode> }>(q.COMPANIES, { query }) : null,
    ]);
    const fromCompanies = (companies?.companies.nodes ?? []).flatMap((company) =>
      company.mainContact ? companyBuyers(company, company.mainContact.id, null) : [],
    );
    return [...fromCompanies, ...customers.nodes.flatMap(fromCustomer)];
  }

  /** Orders and recent draft orders that already carry this PO number. */
  async usesOfPo(poNumber: string): Promise<PoUse[]> {
    const key = poKey(poNumber);
    if (!key) return [];
    const bare = poNumber.replace(/^p\.?o\.?[\s#:-]*/i, '');
    const spellings = [...new Set([poNumber, bare, key, `PO${key}`, `PO ${key}`, `PO-${key}`, `PO${bare}`, `PO ${bare}`, `PO-${bare}`])].filter(Boolean);
    const [{ orders }, drafts] = await Promise.all([
      this.client.send<{ orders: Nodes<PurchaseNode & { cancelledAt: string | null }> }>(q.ORDERS_BY_PO, {
        query: spellings.map((s) => `po_number:${quoted(s)}`).join(' OR '),
      }),
      this.recentDrafts(),
    ]);
    const use = (kind: PoUse['kind'], node: PurchaseNode, isCancelled = false): PoUse => ({
      kind,
      id: node.id,
      name: node.name,
      date: node.createdAt.slice(0, 10),
      isCancelled,
      customerId: node.customer?.id ?? null,
      companyId: node.purchasingEntity?.company?.id ?? null,
    });
    const same = (node: PurchaseNode) => poKey(node.poNumber ?? '') === key;
    return [
      ...orders.nodes.filter(same).map((node) => use('order', node, node.cancelledAt !== null)),
      ...drafts.filter((node) => same(node) && node.status !== 'COMPLETED').map((node) => use('draft order', node)), // a completed one shows up as an order
    ];
  }

  /** The newest draft orders, or the newest ones that fit a search. */
  private async recentDrafts(query: string | null = null): Promise<DraftNode[]> {
    return (await this.client.send<{ draftOrders: Nodes<DraftNode> }>(q.RECENT_DRAFTS, { query })).draftOrders.nodes;
  }

  /** The draft order with this tag. A search can lag behind and the list ends at 100, so use both. */
  async draftByTag(tag: string): Promise<CreatedDraft | null> {
    const [newest, searched] = await Promise.all([this.recentDrafts(), this.recentDrafts(`tag:${quoted(tag)}`)]);
    return [...newest, ...searched].find((draft) => draft.tags.includes(tag)) ?? null;
  }

  async createDraft(input: Record<string, unknown>): Promise<CreatedDraft | { refused: string }> {
    const { draftOrderCreate: answer } = await this.client.send<{
      draftOrderCreate: { draftOrder: CreatedDraft | null; userErrors: { field: string[] | null; message: string }[] } | null;
    }>(q.DRAFT_ORDER_CREATE, { input });
    if (answer?.draftOrder?.id) return answer.draftOrder;
    if (answer?.userErrors?.length) return { refused: answer.userErrors.map((error) => error.message).join(' ').slice(0, 300) };
    throw new ShopifyError('Shopify answered without a draft order', false);
  }

  async draft(id: string): Promise<SavedDraft | null> {
    return (await this.client.send<{ draftOrder: SavedDraft | null }>(q.DRAFT_ORDER, { id })).draftOrder;
  }
}

const number = (gid: string) => gid.split('/').at(-1) ?? '';

function companyBuyers(company: Omit<CompanyNode, 'mainContact'>, contactId: string, contact: CustomerNode | null): Buyer[] {
  return company.locations.nodes.map((location) => ({
    key: `company-${number(company.id)}-${number(contactId)}-${number(location.id)}`,
    name: company.name,
    detail: [location.name === company.name ? '' : location.name, contact?.displayName ?? ''].filter(Boolean).join(', '),
    email: contact?.defaultEmailAddress?.emailAddress ?? null,
    customerId: contact?.id ?? null,
    companyId: company.id,
    contactId,
    locationId: location.id,
  }));
}

function fromCustomer(customer: CustomerNode): Buyer[] {
  const companies = (customer.companyContactProfiles ?? []).flatMap((profile) => companyBuyers(profile.company, profile.id, customer));
  if (companies.length) return companies;
  return [
    {
      key: `customer-${number(customer.id)}`,
      name: customer.displayName,
      detail: '',
      email: customer.defaultEmailAddress?.emailAddress ?? null,
      customerId: customer.id,
      companyId: null,
      contactId: null,
      locationId: null,
    },
  ];
}
