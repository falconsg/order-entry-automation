import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import { approverBrowser } from '../demo/browser';
import { Demo } from '../demo/environment';
import { type Mail, MAIL } from '../demo/mail';
import type { Env } from '../src/env';

export const NOW = Date.parse('2026-12-16T19:00:00Z');
export const MINUTE = 60_000;

/** An email with a table, which the simulated Claude can read. */
export const tableMail = (rows: string[], more: Partial<Mail> & { po?: string; extra?: string } = {}): Mail => ({
  from: { name: 'Example Bakery', address: 'orders@bakery.example' },
  subject: 'Order',
  receivedAt: '2026-12-16T18:00:00Z',
  text: ['SKU | Item | Quantity | Unit | Price', ...rows, ...(more.po === '' ? [] : [`PO number: ${more.po ?? 'B-100'}`]), 'Ship to: Example Bakery, 40 Example Avenue, Springfield, IL 62704, US', more.extra ?? ''].join('\n'),
  ...more,
});

/** The whole Worker with a simulated Shopify and Claude, and a clock the test can move. */
export async function setUp(env: Partial<Env> = {}) {
  const log = (['error', 'warn', 'log'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
  const clock = { now: NOW };
  const demo = new Demo(undefined, { now: () => clock.now, env });
  const person = await approverBrowser(demo);
  return {
    demo,
    clock,
    person,
    shopify: demo.shopify,
    claude: demo.claude,
    logged: () => JSON.stringify(log.flatMap((spy) => spy.mock.calls)),
    order: async (id: number) => (await demo.orders.order(id, clock.now))!,
    points: async (id: number) => (await demo.orders.order(id, clock.now))!.review!.points.map((p) => `${p.level}${p.line ? ` ${p.line}` : ''}: ${p.text}`),
    /** An email arrives and is read. Returns the order's id, counting from 1. */
    arrive: async (mail: Mail = MAIL.clean) => {
      await demo.deliver(mail);
      await demo.readDue();
    },
  };
}

interface Fixture {
  secret: string;
  signedAt: string;
  headers: Record<string, string>;
  body: string;
}

export const fixture = (name: string): Fixture => JSON.parse(readFileSync(`test/fixtures/${name}.json`, 'utf8'));
