/**
 * Every request this app can send to Shopify. One of them writes: DraftOrderCreate.
 * Nothing here completes a draft order, charges for it or sends an invoice.
 *
 * Checked against Shopify's published schema for this version.
 * https://shopify.dev/docs/api/admin-graphql/2026-10
 */
export const API_VERSION = '2026-10';

const VARIANT = `
  fragment Variant on ProductVariant {
    id
    sku
    displayName
    price
    inventoryQuantity
    inventoryPolicy
    inventoryItem { tracked }
    product { status }
    contextualPricing(context: { companyLocationId: $location }) @include(if: $company) {
      price { amount currencyCode }
      quantityRule { minimum maximum increment }
      quantityPriceBreaks(first: 10) { nodes { minimumQuantity price { amount } } }
    }
  }`;

/** With a company location, Shopify also returns that company's own prices and quantity rules. */
export const FIND_VARIANTS = `
  query FindVariants($query: String!, $after: String, $location: ID, $company: Boolean!) {
    productVariants(first: 20, after: $after, query: $query) {
      nodes { ...Variant }
      pageInfo { hasNextPage endCursor }
    }
  }${VARIANT}`;

export const VARIANTS_BY_ID = `
  query VariantsById($ids: [ID!]!, $location: ID, $company: Boolean!) {
    nodes(ids: $ids) { ...Variant }
  }${VARIANT}`;

export const SHOP = 'query Shop { shop { currencyCode } }';

const CUSTOMER = `
  fragment Buyer on Customer {
    id
    displayName
    defaultEmailAddress { emailAddress }
    companyContactProfiles @include(if: $b2b) {
      id
      company { id name locations(first: 20) { nodes { id name } } }
    }
  }`;

export const CUSTOMERS = `
  query Customers($query: String!, $b2b: Boolean!) {
    customers(first: 5, query: $query) { nodes { ...Buyer } }
  }${CUSTOMER}`;

export const COMPANIES = `
  query Companies($query: String!) {
    companies(first: 5, query: $query) {
      nodes { id name mainContact { id } locations(first: 20) { nodes { id name } } }
    }
  }`;

const PURCHASER = 'customer { id } purchasingEntity { ... on PurchasingCompany { company { id } } }';

export const ORDERS_BY_PO = `
  query OrdersByPo($query: String!) {
    orders(first: 20, query: $query, reverse: true) {
      nodes { id name poNumber createdAt cancelledAt ${PURCHASER} }
    }
  }`;

/** Draft orders can't be searched by PO number, so without a query this reads the newest ones. */
export const RECENT_DRAFTS = `
  query RecentDrafts($query: String) {
    draftOrders(first: 100, reverse: true, query: $query) {
      nodes { id name status poNumber tags createdAt ${PURCHASER} }
    }
  }`;

export const DRAFT_ORDER_CREATE = `
  mutation DraftOrderCreate($input: DraftOrderInput!) {
    draftOrderCreate(input: $input) {
      draftOrder { id name }
      userErrors { field message }
    }
  }`;

export const DRAFT_ORDER = `
  query DraftOrder($id: ID!) {
    draftOrder(id: $id) {
      id
      name
      status
      poNumber
      customer { id }
      purchasingEntity { ... on PurchasingCompany { company { id } location { id } } }
      shippingAddress { company address1 address2 city provinceCode zip countryCodeV2 }
      lineItems(first: 250) {
        nodes {
          quantity
          variant { id }
          priceOverride { amount }
          originalUnitPriceSet { shopMoney { amount currencyCode } }
        }
      }
    }
  }`;
