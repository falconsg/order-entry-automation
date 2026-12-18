/** Put the parts together. Used by the Worker for the page and by the Durable Object for reading. */
import type { Fetcher } from './http';
import { OrderService } from './orders/service';
import { OrderReader } from './reading/claude';
import type { Settings } from './settings';
import { ShopifyClient, type Token } from './shopify/client';
import { ShopifyStore } from './shopify/store';
import type { Orders } from './store/store';

/** The outside world. The demo and the tests bring their own. */
export interface World {
  orders: Orders;
  fetcher: Fetcher;
  now: () => number;
  wait?: (ms: number) => Promise<void>;
  tokens?: Map<string, Token>;
}

const sharedTokens = new Map<string, Token>();
const realWait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function serviceFor(settings: Settings, { orders, fetcher, now, wait = realWait, tokens = sharedTokens }: World): OrderService {
  const client = new ShopifyClient({
    store: settings.shopifyStore,
    clientId: settings.shopifyClientId,
    clientSecret: settings.shopifyClientSecret,
    fetcher,
    now,
    wait,
    tokens,
  });
  return new OrderService({
    orders,
    reader: new OrderReader({ apiKey: settings.anthropicKey, model: settings.model }, fetcher),
    shop: new ShopifyStore(client, settings.b2b),
    fetcher,
    now,
    wait,
    createEnabled: settings.createEnabled,
    largeQuantity: settings.largeQuantity,
  });
}
