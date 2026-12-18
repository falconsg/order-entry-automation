/**
 * An order's way from an email to a draft order.
 *
 *   read      Claude reads it, code compares it with Shopify
 *   correct   a person changes something, and it is compared again
 *   approve   a person says yes, and one draft order is created
 *
 * Only `approve` writes to Shopify, and only the approval page calls it.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { Fetcher } from '../http';
import { IntakeError } from '../intake/email-intake';
import { type LoadedFile, loadFiles } from '../reading/files';
import { type OrderReader, UnreadableError } from '../reading/claude';
import { ShopifyError } from '../shopify/client';
import type { ShopifyStore } from '../shopify/store';
import type { DueOrder, Order, Orders } from '../store/store';
import { checkOrder } from './check';
import { differences, draftInput } from './draft';
import type { Entry, Reading, Review } from './types';

/** Minutes to wait before each new try to read an email. After the last one, a person takes over. */
const TRY_AGAIN_MINUTES = [1, 5, 30];

export type ApproveResult = 'created' | 'changed' | 'stopped' | 'unconfirmed' | 'switched_off' | 'gone' | 'refused' | 'try_again' | 'unknown';

export interface ServiceOptions {
  orders: Orders;
  reader: OrderReader;
  shop: ShopifyStore;
  fetcher: Fetcher;
  now: () => number;
  wait: (ms: number) => Promise<void>;
  createEnabled: boolean;
  largeQuantity: number;
}

export const emptyEntry = (): Entry => ({
  buyerKey: null,
  buyerEmail: '',
  poNumber: '',
  requestedDate: '',
  shipTo: { name: '', address1: '', address2: '', city: '', provinceCode: '', zip: '', countryCode: '' },
  note: '',
  lines: [],
});

const entryFrom = (reading: Reading): Entry => ({
  ...emptyEntry(),
  poNumber: reading.poNumber,
  requestedDate: reading.requestedDate,
  shipTo: reading.shipTo,
  note: reading.notes,
  lines: reading.lines.map((written, i) => ({ id: i + 1, written, sku: written.sku, variantId: null, quantity: written.quantity, price: 'shopify', leftOut: false })),
});

/** What has to stay the same between the page a person saw and the moment of approval. */
const essence = ({ buyer, lines, points, total }: Review) =>
  JSON.stringify([buyer?.key, lines.map((l) => [l.variant?.id, l.shopifyPrice, l.unitPrice]), points.map((p) => [p.level, p.line, p.text]), total]);

interface Checked {
  review: Review;
  /** Orders here with the same PO number that were already decided. */
  knownRepeats: number[];
}

export class OrderService {
  constructor(private readonly options: ServiceOptions) {}

  // Reading

  /** Read the next email that is due. False when there is none. */
  async processNext(): Promise<boolean> {
    const { orders, now } = this.options;
    const due = await orders.takeDue(now());
    if (!due) return false;
    const { order, attempt } = due;
    const isLastTry = attempt > TRY_AGAIN_MINUTES.length;
    if (attempt > TRY_AGAIN_MINUTES.length + 1) {
      // The last try never came to an end, so another one would not either.
      await this.giveUp(order.id, 'the server stopped while it was being read');
      return true;
    }
    try {
      await this.process(due, isLastTry);
    } catch (error) {
      if (!isLastTry && !(error instanceof UnreadableError)) {
        console.warn(JSON.stringify({ event: 'try_later', order: order.id, attempt, reason: reason(error) }));
        await orders.tryLater(order.id, now() + TRY_AGAIN_MINUTES[attempt - 1] * 60_000);
        return true;
      }
      await this.giveUp(order.id, reason(error));
    }
    return true;
  }

  /** Stop trying, and let a person take over with what there is. */
  private async giveUp(id: number, why: string): Promise<void> {
    const { orders, now } = this.options;
    const current = await orders.order(id, now());
    const note = current?.reading
      ? `This could not be compared with Shopify: ${why}. Press "Save and check again".`
      : `Claude could not read this order: ${why}. Fill it in by hand from the original.`;
    await orders.finishReading(id, 'waiting', current?.entry ?? emptyEntry(), null, note, now());
  }

  private async process({ order, attachments }: DueOrder, isLastTry: boolean): Promise<void> {
    const { orders, reader, fetcher, now } = this.options;
    let { reading, entry, files } = order;
    if (!reading || !entry) {
      const loaded: LoadedFile[] = await loadFiles(attachments, fetcher, isLastTry);
      await orders.saveFiles(order.id, loaded);
      files = (await orders.order(order.id, now()))!.files;
      reading = await reader.read(order.email, loaded);
      entry = entryFrom(reading);
      await orders.saveReading(order.id, reading, entry);
    }
    // The order may be in the part that was not read, so then a person has to look.
    const isComplete = files.every((file) => !file.problem) && !order.email.warnings.length;
    if (reading.kind === 'not_an_order' && isComplete) return orders.finishReading(order.id, 'not_order', entry, null, null, now());
    const { review } = await this.check({ ...order, reading, files }, entry);
    await orders.finishReading(order.id, 'waiting', entry, review, null, now());
  }

  private async check(order: Order, entry: Entry): Promise<Checked> {
    const { orders, shop, largeQuantity } = this.options;
    const usesHere = await orders.usesOfPo(entry.poNumber, order.id);
    const review = await checkOrder(shop, { entry, reading: order.reading, email: order.email, files: order.files, usesHere, largeQuantity });
    return { review, knownRepeats: usesHere.flatMap((use) => (use.order?.status === 'done' ? use.order.id : [])) };
  }

  // Correcting

  /** Save what a person corrected, and compare again. False when the page was out of date. */
  async correct(id: number, version: number, entry: Entry, who: string): Promise<boolean> {
    const { orders, now } = this.options;
    const order = await orders.order(id, now());
    if (order?.status !== 'waiting' || order.version !== version) return false;
    let review: Review | null = null;
    let note: string | null = null;
    try {
      ({ review } = await this.check(order, entry));
    } catch (error) {
      if (!(error instanceof ShopifyError)) throw error;
      note = `Your changes are saved, but this could not be compared with Shopify: ${error.message}. Press "Save and check again".`;
    }
    const isSaved = await orders.saveReview(id, version, entry, review, note, now());
    if (isSaved && JSON.stringify(entry) !== JSON.stringify(order.entry)) await orders.addActivity(who, `corrected order ${id}`, now());
    return isSaved;
  }

  // Approving

  /**
   * Create one draft order.
   *
   * 1. Compare with Shopify again. If anything a person should know has changed, show it first.
   * 2. Claim the order in one database step, so a double click can't create two.
   * 3. Look for a draft order that already carries this order's tag.
   * 4. Create it. If the answer is lost, look for the tag. Never send it again.
   * 5. Read it back and compare.
   */
  async approve(id: number, version: number, isConfirmed: boolean, who: string): Promise<ApproveResult> {
    const { orders, now, createEnabled } = this.options;
    if (!createEnabled) return 'switched_off';
    const order = await orders.order(id, now());
    if (order?.status !== 'waiting' || order.version !== version || !order.entry) return 'gone';
    const { entry } = order;

    let current: Checked;
    try {
      current = await this.check(order, entry);
    } catch (error) {
      if (!(error instanceof ShopifyError)) throw error;
      await orders.saveReview(id, version, entry, order.review, `Nothing was created, because this could not be compared with Shopify: ${error.message}.`, now());
      return 'try_again';
    }
    const { review, knownRepeats } = current;
    if (!order.review || essence(order.review) !== essence(review)) {
      await orders.saveReview(id, version, entry, review, null, now());
      return 'changed';
    }
    if (review.points.some((p) => p.level === 'stop')) return 'stopped';
    if (review.points.length && !isConfirmed) return 'unconfirmed';

    if (!(await orders.claim(id, version, who, knownRepeats, now()))) return 'gone';
    await orders.addActivity(who, `approved order ${id}`, now());
    const result = await this.create(order, entry, review);
    await orders.addActivity('Server', RESULT[result](id), now());
    return result;
  }

  private async create(order: Order, entry: Entry, review: Review): Promise<'created' | 'refused' | 'try_again' | 'unknown'> {
    const { orders, shop, now, wait } = this.options;
    let draft: { id: string; name: string } | null = null;
    try {
      draft = await this.findDraft(order.ref);
    } catch (error) {
      // Nothing was sent yet, so the order can simply be approved again.
      await orders.finishCreating(order.id, 'waiting', null, `Nothing was created. ${reason(error)}.`, now());
      return 'try_again';
    }
    if (!draft) {
      try {
        const answer = await shop.createDraft(draftInput(order.ref, entry, review, order.email));
        if ('refused' in answer) {
          await orders.finishCreating(order.id, 'waiting', null, `Shopify refused it, and nothing was created: ${answer.refused}`, now());
          return 'refused';
        }
        draft = answer;
      } catch (error) {
        if (error instanceof ShopifyError && error.definite) {
          await orders.finishCreating(order.id, 'waiting', null, `Nothing was created. ${error.message}.`, now());
          return 'try_again';
        }
        await wait(3000);
        draft = await this.findDraft(order.ref).catch(() => null);
        if (!draft) {
          // Not finding it proves nothing: Shopify may still be working on it.
          await orders.finishCreating(order.id, 'unknown', null, `${reason(error)}.`, now());
          return 'unknown';
        }
      }
    }
    await this.finishCreated(order.id, draft, entry, review);
    return 'created';
  }

  /** The draft order exists. Nothing after this point may say otherwise. */
  private async finishCreated(id: number, draft: { id: string; name: string }, entry: Entry, review: Review): Promise<void> {
    const { orders, shop, now } = this.options;
    let note: string | null = null;
    try {
      const saved = await shop.draft(draft.id);
      const found = saved ? differences(saved, entry, review) : ['it could not be found again'];
      if (found.length) note = `Check the draft order in Shopify, because it is not exactly what was approved: ${found.join('; ')}.`;
    } catch (error) {
      note = `It was created, but could not be read back to compare: ${reason(error)}.`;
    }
    await orders.finishCreating(id, 'created', draft, note, now());
  }

  private async findDraft(ref: string): Promise<{ id: string; name: string } | null> {
    const found = await this.options.shop.draftByTag(ref);
    return found && { id: found.id, name: found.name };
  }

  /** Look once more for a draft order whose creation was unclear. */
  async lookAgain(id: number, who: string): Promise<boolean> {
    const { orders, now } = this.options;
    const order = await orders.order(id, now());
    if (order?.status !== 'unknown' || !order.entry || !order.review) return false;
    const draft = await this.findDraft(order.ref).catch(() => null);
    if (!draft) return false;
    await this.finishCreated(id, draft, order.entry, order.review);
    await orders.addActivity(who, `found the draft order for order ${id} in Shopify`, now());
    return true;
  }
}

const RESULT = {
  created: (id: number) => `created the draft order for order ${id}`,
  refused: (id: number) => `Shopify refused order ${id}`,
  try_again: (id: number) => `could not reach Shopify for order ${id}; nothing was created`,
  unknown: (id: number) => `lost the connection while creating order ${id}`,
};

const reason = (error: unknown): string => {
  if (error instanceof ShopifyError || error instanceof UnreadableError) return error.message;
  if (error instanceof IntakeError) return 'an attachment could not be downloaded';
  if (error instanceof Anthropic.BadRequestError) return 'Claude refused the request. The reason may be the file, or the spending limit in the Claude Console';
  if (error instanceof Anthropic.AnthropicError) return 'Claude did not answer';
  console.error(JSON.stringify({ event: 'error', message: error instanceof Error ? error.message : 'unknown' }));
  return 'something went wrong on this server';
};
