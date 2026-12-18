/** The words this app uses for an order on its way from an email to Shopify. */

/** What Claude read. Empty strings and nulls mean "not on the order". */
export interface Reading {
  kind: 'new_order' | 'change_or_cancel' | 'not_an_order';
  summary: string;
  customerName: string;
  poNumber: string;
  /** YYYY-MM-DD, or empty. */
  requestedDate: string;
  shipTo: Address;
  currency: string;
  orderTotal: number | null;
  /** Instructions for the seller, such as "call before delivery". */
  notes: string;
  /** The email holds more than one purchase order. Only the first one is read. */
  hasMoreOrders: boolean;
  lines: WrittenLine[];
}

export interface WrittenLine {
  sku: string;
  description: string;
  quantity: number | null;
  unit: string;
  unitPrice: number | null;
  lineTotal: number | null;
}

export interface Address {
  name: string;
  address1: string;
  address2: string;
  city: string;
  provinceCode: string;
  zip: string;
  countryCode: string;
}

/** What a person can correct. It starts as what Claude read. */
export interface Entry {
  /** The buyer a person picked. Null: use the sender, if that is one clear customer. */
  buyerKey: string | null;
  /** An address a person typed to look the customer up. */
  buyerEmail: string;
  poNumber: string;
  requestedDate: string;
  shipTo: Address;
  note: string;
  lines: EntryLine[];
}

export interface EntryLine {
  id: number;
  /** As it stands on the order. Null for a line a person added. */
  written: WrittenLine | null;
  sku: string;
  /** A suggestion a person picked. Null: go by the SKU. */
  variantId: string | null;
  quantity: number | null;
  /** Whose price to use. */
  price: 'shopify' | 'order';
  leftOut: boolean;
}

export interface Buyer {
  key: string;
  name: string;
  detail: string;
  email: string | null;
  customerId: string | null;
  companyId: string | null;
  contactId: string | null;
  locationId: string | null;
}

export interface Variant {
  id: string;
  sku: string;
  name: string;
  price: number;
  currency: string;
  /** Lower prices from a certain quantity, for B2B companies. */
  breaks: { from: number; price: number }[];
  rule: { minimum: number; maximum: number | null; increment: number } | null;
  /** Null when Shopify doesn't count this product's stock. */
  stock: number | null;
  sellsWithoutStock: boolean;
  isActive: boolean;
}

/** Something that already carries the same PO number. */
export interface PoUse {
  kind: 'order' | 'draft order' | 'email';
  id: string;
  name: string;
  date: string;
  isCancelled: boolean;
  customerId: string | null;
  companyId: string | null;
  /** For an email: the order here, and whether it became a draft order or may have. */
  order?: { id: number; status: 'open' | 'done'; draftId: string | null };
}

/** Something a person should know. "stop" has to be fixed, "check" has to be confirmed. */
export interface Point {
  level: 'stop' | 'check';
  /** The line it is about, or null for the whole order. */
  line: number | null;
  text: string;
  /** About a PO number that was used before. */
  isRepeat?: boolean;
  /** Another order here to look at. */
  order?: number;
}

export interface ReviewLine {
  id: number;
  variant: Variant | null;
  candidates: Variant[];
  /** Shopify's price for this customer and quantity. */
  shopifyPrice: number | null;
  /** The price on the order, when it could be used. */
  orderPrice: number | null;
  /** The price that goes into the draft order. */
  unitPrice: number | null;
}

/** The order compared with Shopify, at one moment. */
export interface Review {
  currency: string;
  buyer: Buyer | null;
  buyerOptions: Buyer[];
  sender: 'known' | 'unknown';
  lines: ReviewLine[];
  points: Point[];
  total: number;
}

/** The parts of an email that are kept. */
export interface StoredEmail {
  from: { name: string; address: string } | null;
  subject: string;
  receivedAt: string;
  text: string;
  isVerified: boolean;
  warnings: string[];
}

export interface StoredFile {
  id: number;
  name: string;
  kind: 'pdf' | 'csv' | 'other';
  size: number;
  /** Why it was not read, or empty. */
  problem: string;
}
