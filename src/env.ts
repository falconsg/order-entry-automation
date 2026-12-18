/** Bindings, settings and secrets. Settings live in wrangler.jsonc, secrets are set with `wrangler secret put`. */
import type { OrdersObject } from './store/durable-object';

export interface Env {
  ORDERS: DurableObjectNamespace<OrdersObject>;
  RATE_LIMITER?: RateLimit;

  BUSINESS_NAME?: string;
  TIME_ZONE?: string;
  /** Comma-separated Google accounts that may open the orders page and approve. */
  APPROVER_EMAILS?: string;
  /** Draft orders are created only when this is "true". */
  CREATE_ENABLED?: string;
  /** Like "example.myshopify.com". */
  SHOPIFY_STORE?: string;
  SHOPIFY_CLIENT_ID?: string;
  /** "true" when the store uses Shopify's B2B companies. */
  SHOPIFY_B2B?: string;
  /** A quantity above this gets a second look. */
  LARGE_QUANTITY?: string;
  CLAUDE_MODEL?: string;

  /** Secrets. */
  INTAKE_SIGNING_SECRET?: string;
  SHOPIFY_CLIENT_SECRET?: string;
  ANTHROPIC_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** 32 random bytes, base64url. Encrypts the short-lived sign-in cookie. */
  COOKIE_KEY?: string;
}

export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}
