/**
 * Takes in emails from gmail-webhook. It only checks and stores them, so it can answer
 * at once; the reading happens afterwards and can be tried again without the sender.
 */
import type { StoredEmail } from '../orders/types';
import type { Orders } from '../store/store';
import { type EmailEvent, IntakeError, readEmailEvent } from './email-intake';

const newRef = () => `OE-${[...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()}`;

/** Some senders put the table only in the HTML, and some flatten it in the plain text. Take the fuller one. */
export function bodyText({ text, htmlText }: EmailEvent['message']): string {
  if (htmlText && (htmlText.includes(' | ') || htmlText.trim().length > text.trim().length)) return htmlText;
  return text;
}

export async function receiveEmail(request: Request, secret: string, orders: Orders, now: () => number): Promise<Response> {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  let event: EmailEvent;
  try {
    event = await readEmailEvent(request, secret, now());
  } catch (error) {
    if (error instanceof IntakeError) return new Response(error.message, { status: error.status });
    throw error;
  }
  const { message } = event;
  const email: StoredEmail = {
    from: message.from,
    subject: message.subject.slice(0, 500),
    receivedAt: message.receivedAt,
    text: bodyText(message),
    isVerified: message.authentication.senderVerified,
    warnings: event.warnings,
  };
  const isNew = await orders.receive(event.id, newRef(), email, message.attachments, now());
  return new Response(null, { status: isNew ? 204 : 200 });
}
