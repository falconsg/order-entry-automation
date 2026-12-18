/**
 * `npm run demo:web`: the real orders page on this computer, with a made-up wholesaler.
 * Google sign-in is skipped here, in the demo only.
 */
import { createServer, type IncomingMessage } from 'node:http';
import { redirect } from '../src/web/cookies';
import { approverBrowser } from './browser';
import { Demo } from './environment';
import { MAIL } from './mail';

const PORT = Number(process.env.PORT ?? 8794);
const ORIGIN = `http://localhost:${PORT}`;

async function toRequest(message: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of message) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) if (value) headers.set(name, String(value));
  const hasBody = message.method !== 'GET' && message.method !== 'HEAD';
  return new Request(ORIGIN + message.url, { method: message.method, headers, ...(hasBody ? { body: Buffer.concat(chunks) } : {}) });
}

export async function run(): Promise<void> {
  const demo = new Demo(ORIGIN);
  await seed(demo);
  let printed = demo.shopify.drafts.length;

  const server = createServer(async (message, reply) => {
    try {
      const request = await toRequest(message);
      let response: Response;
      if (message.headers.host !== `localhost:${PORT}`) response = new Response(`This demo only answers on ${ORIGIN}`, { status: 421 });
      else if (new URL(request.url).pathname === '/login') response = redirect('/orders', [await demo.signIn()]);
      else response = await demo.request(request);
      for (; printed < demo.shopify.drafts.length; printed++) {
        const draft = demo.shopify.drafts[printed];
        console.log(`Pretend Shopify got draft order ${draft.name}: ${JSON.stringify(draft.input, null, 2)}`);
      }
      for (const [name, value] of response.headers) if (name !== 'set-cookie') reply.setHeader(name, value);
      reply.setHeader('set-cookie', response.headers.getSetCookie());
      reply.writeHead(response.status).end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error(error);
      reply.writeHead(500).end('Demo error');
    }
  });
  server.listen(PORT, 'localhost', () => {
    console.log(`Orders: ${ORIGIN}/orders`);
    console.log('Everything is made up and forgotten when you stop it (Ctrl+C). Draft orders are only printed here.');
  });
}

/** Two days at Example Kitchen Supply. The first order is already done; the rest waits for you. */
async function seed(demo: Demo): Promise<void> {
  await demo.deliver(MAIL.clean);
  await demo.readDue();
  await (await approverBrowser(demo)).press(1, 'approve');
  for (const mail of [MAIL.differs, MAIL.repeat, MAIL.hotel, MAIL.forged, MAIL.thanks]) await demo.deliver(mail);
  await demo.readDue();
}
