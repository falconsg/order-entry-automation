/** "Sign in with Google" with PKCE. It only asks who you are, and gets no access to anyone's Google data. */
import { randomToken, sha256 } from '../crypto';
import type { Env } from '../env';
import { type Fetcher, limitedJson } from '../http';
import type { Settings } from '../settings';
import type { Orders } from '../store/store';
import { clearCookie, openFlow, redirect, setCookie, startFlow } from './cookies';
import { messagePage } from './html';

export const SESSION_COOKIE = '__Host-session';
const SESSION_SECONDS = 12 * 3600;
const again = { href: '/login', label: 'Sign in again' };

export const isApprover = (email: string, settings: Settings): boolean => settings.approverEmails.includes(email.toLowerCase());

/** Start a browser session. Only the hash of the session id is stored. */
export async function createSession(orders: Orders, email: string, now: number): Promise<string> {
  const id = randomToken();
  await orders.createSession(await sha256(id), email.toLowerCase(), randomToken(), now + SESSION_SECONDS * 1000, now);
  return setCookie(SESSION_COOKIE, id, SESSION_SECONDS);
}

export async function handleSignIn(
  request: Request,
  env: Env,
  { settings, orders, fetcher, now }: { settings: Settings; orders: Orders; fetcher: Fetcher; now: () => number },
): Promise<Response> {
  const url = new URL(request.url);
  const redirectUri = `${url.origin}/login/callback`;

  if (url.pathname === '/login') {
    const visitor = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    if (env.RATE_LIMITER && !(await env.RATE_LIMITER.limit({ key: visitor })).success) {
      return messagePage('Please wait', 'Too many sign-in attempts. Try again in a minute.', 429);
    }
    const flow = await startFlow(env.COOKIE_KEY!);
    const google = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    google.search = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID!,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email',
      state: flow.state,
      code_challenge: await sha256(flow.verifier),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    }).toString();
    return redirect(google.href, [flow.cookie]);
  }

  const verifier = await openFlow(request, env.COOKIE_KEY!);
  const code = url.searchParams.get('code');
  if (!verifier || !code) return messagePage('Sign-in did not finish', 'It was cancelled or took too long.', 400, again);

  const email = await verifiedEmail(env, fetcher, { code, verifier, redirectUri });
  if (!email || !isApprover(email, settings)) {
    console.log(JSON.stringify({ event: 'sign_in_refused' }));
    return messagePage('You cannot open this page', `${email ?? 'This account'} is not on the list of people who approve orders.`, 403, again);
  }
  await orders.addActivity(email, 'signed in', now());
  return redirect('/orders', [await createSession(orders, email, now()), clearCookie()]);
}

/** Exchange the code and read who signed in. Google's token is used once and not stored. */
async function verifiedEmail(env: Env, fetcher: Fetcher, options: { code: string; verifier: string; redirectUri: string }): Promise<string | null> {
  const tokens = await fetcher('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: options.code,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: options.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: options.verifier,
    }).toString(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!tokens.ok) throw new Error(`Google sign-in failed (${tokens.status})`);
  const { access_token } = await limitedJson<{ access_token?: string }>(tokens);
  const profile = await fetcher('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${access_token}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!profile.ok) throw new Error(`Google profile failed (${profile.status})`);
  const user = await limitedJson<{ email?: string; email_verified?: boolean }>(profile);
  return user.email && user.email_verified === true ? user.email.toLowerCase() : null;
}
