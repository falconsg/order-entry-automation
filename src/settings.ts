/** Turn the Worker's settings into checked values, and name the ones that are missing or wrong. */
import type { Env } from './env';

export const DEFAULT_MODEL = 'claude-opus-5-5';

export interface Settings {
  businessName: string;
  timeZone: string;
  approverEmails: string[];
  createEnabled: boolean;
  shopifyStore: string;
  shopifyClientId: string;
  shopifyClientSecret: string;
  b2b: boolean;
  largeQuantity: number;
  signingSecret: string;
  anthropicKey: string;
  model: string;
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function readSettings(env: Env): { settings: Settings; problems: string[] } {
  const problems: string[] = [];
  const read = (name: keyof Env, isValid: (value: string) => boolean, optional = false): string => {
    const value = String(env[name] ?? '').trim();
    if (value ? isValid(value) : optional) return value;
    problems.push(name);
    return '';
  };
  const isOn = (name: keyof Env) => read(name, (v) => /^(true|false)$/i.test(v), true).toLowerCase() === 'true';
  const secret = (value: string) => !/\s/.test(value); // catches a pasted command

  const settings: Settings = {
    businessName: read('BUSINESS_NAME', (v) => v.length <= 80),
    timeZone: read('TIME_ZONE', isTimeZone),
    approverEmails: read('APPROVER_EMAILS', (v) => v.split(',').every((email) => /^\s*[^\s@,]+@[^\s@,]+\s*$/.test(email)))
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
    createEnabled: isOn('CREATE_ENABLED'),
    shopifyStore: read('SHOPIFY_STORE', (v) => /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(v)),
    shopifyClientId: read('SHOPIFY_CLIENT_ID', secret),
    shopifyClientSecret: read('SHOPIFY_CLIENT_SECRET', secret),
    b2b: isOn('SHOPIFY_B2B'),
    largeQuantity: Number(read('LARGE_QUANTITY', (v) => /^[1-9]\d{0,6}$/.test(v), true) || 500),
    signingSecret: read('INTAKE_SIGNING_SECRET', (v) => /^whsec_[A-Za-z0-9+/]{32,}={0,2}$/.test(v)),
    anthropicKey: read('ANTHROPIC_API_KEY', secret),
    model: read('CLAUDE_MODEL', (v) => /^[\w.-]+$/.test(v), true) || DEFAULT_MODEL,
  };
  read('GOOGLE_CLIENT_ID', secret);
  read('GOOGLE_CLIENT_SECRET', secret);
  read('COOKIE_KEY', (v) => /^[\w-]{43}$/.test(v));
  return { settings, problems };
}
