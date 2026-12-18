/**
 * Talks to one Shopify store: gets a token, sends a request, and sorts what can go wrong.
 *
 * Tokens: https://shopify.dev/docs/apps/build/authentication-authorization/client-credentials-grant
 * Errors: https://shopify.dev/docs/api/usage/response-codes
 * Limits: https://shopify.dev/docs/apps/build/apis/graphql-admin/rate-limits
 */
import { type Fetcher, limitedJson } from '../http';
import { API_VERSION } from './queries';

/** `definite` means Shopify certainly did not carry out the request. */
export class ShopifyError extends Error {
  constructor(
    message: string,
    readonly definite: boolean,
  ) {
    super(message);
    this.name = 'ShopifyError';
  }
}

export interface Token {
  value: string;
  expires: number;
}

export interface ShopifyOptions {
  store: string;
  clientId: string;
  clientSecret: string;
  fetcher: Fetcher;
  now: () => number;
  wait: (ms: number) => Promise<void>;
  /** Shared between requests, so that not every page view asks for a new token. Never stored. */
  tokens: Map<string, Token>;
}

interface GraphQlError {
  message?: string;
  extensions?: { code?: string };
}

interface GraphQlAnswer<T> {
  data?: T | null;
  errors?: GraphQlError[] | string;
  extensions?: { cost?: { requestedQueryCost: number; throttleStatus: { currentlyAvailable: number; restoreRate: number } } };
}

const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
const MAX_TRIES = 4;
const EARLY_MS = 5 * 60_000;

export class ShopifyClient {
  /** One new token at a time, or requests that run side by side would each ask for their own. */
  private renewal: Promise<string> | null = null;

  constructor(private readonly options: ShopifyOptions) {}

  /**
   * Send one request. It is repeated only when Shopify says it did not run: too many
   * requests, or an expired token. Anything unclear is left to the caller.
   */
  async send<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const { store, fetcher, wait, tokens } = this.options;
    let renewed = false;
    for (let attempt = 1; ; attempt++) {
      const token = await this.token();
      let response: Response;
      try {
        response = await fetcher(`https://${store}/admin/api/${API_VERSION}/graphql.json`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
          body: JSON.stringify({ query, variables }),
          redirect: 'manual',
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        throw new ShopifyError('Shopify did not answer', false);
      }
      if (response.status === 401 && !renewed) {
        if (tokens.get(store)?.value === token) tokens.delete(store);
        renewed = true;
        continue;
      }
      if (response.status === 401) throw new ShopifyError('Shopify refused the access token', true);
      if (response.status === 402) throw new ShopifyError('Shopify says this store is frozen', true);
      if (response.status === 403 || response.status === 423) throw new ShopifyError('Shopify has locked this store or app', true);
      if (response.status !== 200) throw new ShopifyError(`Shopify answered with an error (HTTP ${response.status})`, false);
      const used = response.headers.get('X-Shopify-API-Version');
      if (used && used !== API_VERSION) console.warn(JSON.stringify({ event: 'shopify_version', asked: API_VERSION, used }));

      let answer: GraphQlAnswer<T>;
      try {
        answer = await limitedJson<GraphQlAnswer<T>>(response, MAX_ANSWER_BYTES);
      } catch {
        throw new ShopifyError("Shopify's answer could not be read", false);
      }
      const errors = Array.isArray(answer.errors) ? answer.errors : answer.errors ? [{ message: answer.errors }] : [];
      if (!errors.length && answer.data) return answer.data;

      const has = (code: string) => errors.some((error) => error.extensions?.code === code);
      if (has('THROTTLED')) {
        if (attempt === MAX_TRIES) throw new ShopifyError('Shopify is too busy right now', true);
        const cost = answer.extensions?.cost;
        const missing = cost ? cost.requestedQueryCost - cost.throttleStatus.currentlyAvailable : 0;
        await wait(Math.min(10_000, Math.max(1000, cost ? (missing / cost.throttleStatus.restoreRate) * 1000 : 1000)));
        continue;
      }
      const message = errors.map((error) => String(error.message ?? '')).join(' ').slice(0, 300) || 'no data';
      if (has('ACCESS_DENIED')) throw new ShopifyError(`The Shopify app is missing a permission: ${message}`, true);
      // Without a "data" entry, the request was turned down before it ran (GraphQL specification, 7.1).
      throw new ShopifyError(`Shopify answered with an error: ${message}`, !('data' in answer) && !has('INTERNAL_SERVER_ERROR'));
    }
  }

  private async token(): Promise<string> {
    const { store, now, tokens } = this.options;
    const known = tokens.get(store);
    if (known && known.expires > now()) return known.value;
    this.renewal ??= this.newToken().finally(() => (this.renewal = null));
    return this.renewal;
  }

  private async newToken(): Promise<string> {
    const { store, clientId, clientSecret, fetcher, now, tokens } = this.options;
    let response: Response;
    try {
      response = await fetcher(`https://${store}/admin/oauth/access_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }).toString(),
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ShopifyError('Shopify did not answer', true);
    }
    const answer = response.ok ? await limitedJson<{ access_token?: string; expires_in?: number }>(response).catch(() => null) : null;
    if (!answer?.access_token) {
      throw new ShopifyError(`Shopify did not give this app a token (HTTP ${response.status}). Check the client ID, the secret and that the app is installed`, true);
    }
    tokens.set(store, { value: answer.access_token, expires: now() + (answer.expires_in ?? 3600) * 1000 - EARLY_MS });
    return answer.access_token;
  }
}
