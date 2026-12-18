/**
 * Worker entry point.
 *
 *   /email              orders from gmail-webhook, signed
 *   /login, /orders     the page where people check and approve
 */
import type { Env } from './env';
import { defaultFetcher } from './http';
import { receiveEmail } from './intake/receive';
import { serviceFor, type World } from './services';
import { readSettings } from './settings';
import { ordersFor } from './store/durable-object';
import { redirect } from './web/cookies';
import { messagePage } from './web/html';
import { handleOrders } from './web/orders';
import { handleSignIn } from './web/sign-in';

export { OrdersObject } from './store/durable-object';

export async function handle(request: Request, env: Env, world: World): Promise<Response> {
  const { pathname } = new URL(request.url);
  const { settings, problems } = readSettings(env);
  try {
    if (pathname === '/email') {
      // 503 tells the sender to hold the mail back and try again later.
      if (problems.length) return new Response('Setup is not finished', { status: 503 });
      return await receiveEmail(request, settings.signingSecret, world.orders, world.now);
    }
    if (pathname === '/' && request.method === 'GET') return redirect('/orders');
    const isSignIn = pathname === '/login' || pathname === '/login/callback';
    if (!isSignIn && pathname !== '/logout' && pathname !== '/orders' && !pathname.startsWith('/orders/')) return new Response('Not found', { status: 404 });
    if (problems.length) {
      return messagePage('Setup is not finished', `These settings are missing or not valid: ${problems.join(', ')}.`, 503);
    }
    if (isSignIn) {
      return request.method === 'GET' ? await handleSignIn(request, env, { settings, ...world }) : new Response('Method not allowed', { status: 405 });
    }
    return await handleOrders(request, { settings, service: serviceFor(settings, world), ...world });
  } catch (error) {
    console.error(JSON.stringify({ event: 'error', path: pathname.replace(/\d+/g, 'N'), message: error instanceof Error ? error.message : 'unknown' }));
    if (pathname === '/email') return new Response('Error', { status: 500 });
    return messagePage('Something went wrong', 'The page could not be loaded. The server log has details.', 500, { href: '/orders', label: 'Back to the orders' });
  }
}

export default {
  fetch(request, env, ctx) {
    const response = handle(request, env, { orders: ordersFor(env), fetcher: defaultFetcher, now: Date.now });
    ctx.waitUntil(response); // finish an approval even if the person closes the page
    return response;
  },
} satisfies ExportedHandler<Env>;
