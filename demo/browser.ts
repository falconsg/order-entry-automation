/** A minimal browser with a cookie jar, for the walkthrough and the tests. It fills in the page's real form. */
import type { Demo } from './environment';

const unescape = (value: string) => value.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));

export class Browser {
  readonly cookies = new Map<string, string>();

  constructor(private readonly demo: Demo) {}

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    const response = await this.demo.request(new Request(this.demo.origin + path, { ...init, headers }));
    response.headers.getSetCookie().forEach((cookie) => this.keep(cookie));
    return response;
  }

  keep(cookie: string): void {
    const [name, value] = cookie.split(';')[0].split(/=(.*)/s);
    if (value) this.cookies.set(name, value);
    else this.cookies.delete(name);
  }

  async page(path: string): Promise<string> {
    return (await this.request(path)).text();
  }

  /** The fields of the page's form, filled in as a browser would send them. */
  static fields(html: string): Record<string, string> {
    const form = /<form method="post" action="\/orders\/\d+">([\s\S]*?)<\/form>/.exec(html)?.[1] ?? '';
    const fields: Record<string, string> = {};
    for (const [tag] of form.matchAll(/<input [^>]*>/g)) {
      if (/type="checkbox"/.test(tag) && !/ checked/.test(tag)) continue;
      fields[/name="([^"]*)"/.exec(tag)![1]] = unescape(/value="([^"]*)"/.exec(tag)?.[1] ?? '');
    }
    for (const [, name, text] of form.matchAll(/<textarea name="([^"]*)"[^>]*>([^<]*)</g)) fields[name] = unescape(text);
    for (const [, name, options] of form.matchAll(/<select name="([^"]*)">([\s\S]*?)<\/select>/g)) {
      fields[name] = unescape((/value="([^"]*)" selected/.exec(options) ?? /value="([^"]*)"/.exec(options))![1]);
    }
    return fields;
  }

  /** Send a page's form with some fields changed. Returns where it leads. */
  async send(html: string, path: string, changes: Record<string, string>, origin = this.demo.origin): Promise<Response> {
    const body = new URLSearchParams({ ...Browser.fields(html), ...changes }).toString();
    return this.request(path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(new TextEncoder().encode(body).length) },
      body,
    });
  }

  /** Open an order, change some fields, press a button, and return the page that follows. */
  async press(id: number, button: string, changes: Record<string, string> = {}): Promise<string> {
    const path = `/orders/${id}`;
    const response = await this.send(await this.page(path), path, { ...changes, do: button });
    return this.page(response.headers.get('Location') ?? path);
  }
}

export const noticeOn = (html: string): string | undefined => {
  const text = /role="status"><p>([^<]+)/.exec(html)?.[1];
  return text && unescape(text);
};

/** A browser where an approver is already signed in. */
export async function approverBrowser(demo: Demo): Promise<Browser> {
  const browser = new Browser(demo);
  browser.keep(await demo.signIn());
  return browser;
}
