/** Cookies, redirects, and the short-lived state that protects a sign-in round trip. */
import { randomToken, sameSecret, seal, unseal } from '../crypto';

export function setCookie(name: string, value: string, seconds: number): string {
  return `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`;
}

export const clearCookie = (name = FLOW_COOKIE) => setCookie(name, '', 0);

export function readCookie(request: Request, name: string): string | null {
  const found = (request.headers.get('Cookie') ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`));
  return found.length === 1 ? found[0].slice(name.length + 1) || null : null;
}

export function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store' });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(null, { status: 303, headers });
}

const FLOW_COOKIE = '__Host-flow';
const FLOW_SECONDS = 600;

interface Flow {
  state: string;
  verifier: string;
  expires: number;
}

/**
 * Begin a trip to Google. The state and PKCE verifier travel in an encrypted cookie,
 * so nothing has to be stored for visitors who never return.
 */
export async function startFlow(key: string): Promise<{ state: string; verifier: string; cookie: string }> {
  const flow: Flow = { state: randomToken(), verifier: randomToken(), expires: Date.now() + FLOW_SECONDS * 1000 };
  const sealed = await seal(flow, key, 'sign-in');
  return { state: flow.state, verifier: flow.verifier, cookie: setCookie(FLOW_COOKIE, sealed, FLOW_SECONDS) };
}

/** The PKCE verifier, if this callback belongs to a trip this browser started. */
export async function openFlow(request: Request, key: string): Promise<string | null> {
  const sealed = readCookie(request, FLOW_COOKIE);
  if (!sealed) return null;
  try {
    const flow = await unseal<Flow>(sealed, key, 'sign-in');
    const state = new URL(request.url).searchParams.get('state') ?? '';
    if (flow.expires <= Date.now() || !(await sameSecret(state, flow.state))) return null;
    return flow.verifier;
  } catch {
    return null;
  }
}
