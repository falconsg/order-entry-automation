import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../env';
import { defaultFetcher } from '../http';
import { serviceFor } from '../services';
import { readSettings } from '../settings';
import { asOrders, type Orders, OrderStore } from './store';

type Args<K extends keyof OrderStore> = Parameters<OrderStore[K]>;

/** One instance holds everything. Each method hands over to OrderStore, and the alarm reads new emails. */
export class OrdersObject extends DurableObject<Env> implements Record<keyof OrderStore, unknown> {
  private readonly store: OrderStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new OrderStore(ctx.storage.sql as never);
  }

  async receive(...a: Args<'receive'>) {
    const isNew = this.store.receive(...a);
    await this.setAlarm();
    return isNew;
  }

  /** Read one email, then come back for the next. An alarm may run for 15 minutes; a request may not. */
  override async alarm(): Promise<void> {
    const { settings, problems } = readSettings(this.env);
    if (problems.length) {
      await this.ctx.storage.setAlarm(Date.now() + 5 * 60_000); // keep the emails until the settings are right
      return;
    }
    await serviceFor(settings, { orders: asOrders(this.store), fetcher: defaultFetcher, now: Date.now }).processNext();
    await this.setAlarm();
  }

  private async setAlarm(): Promise<void> {
    const due = this.store.nextDue();
    if (due !== null) await this.ctx.storage.setAlarm(Math.max(due, Date.now()));
  }

  nextDue(...a: Args<'nextDue'>) { return this.store.nextDue(...a); }
  takeDue(...a: Args<'takeDue'>) { return this.store.takeDue(...a); }
  tryLater(...a: Args<'tryLater'>) { return this.store.tryLater(...a); }
  saveFiles(...a: Args<'saveFiles'>) { return this.store.saveFiles(...a); }
  saveReading(...a: Args<'saveReading'>) { return this.store.saveReading(...a); }
  finishReading(...a: Args<'finishReading'>) { return this.store.finishReading(...a); }
  order(...a: Args<'order'>) { return this.store.order(...a); }
  file(...a: Args<'file'>) { return this.store.file(...a); }
  saveReview(...a: Args<'saveReview'>) { return this.store.saveReview(...a); }
  usesOfPo(...a: Args<'usesOfPo'>) { return this.store.usesOfPo(...a); }
  claim(...a: Args<'claim'>) { return this.store.claim(...a); }
  finishCreating(...a: Args<'finishCreating'>) { return this.store.finishCreating(...a); }
  move(...a: Args<'move'>) { return this.store.move(...a); }
  list(...a: Args<'list'>) { return this.store.list(...a); }
  createSession(...a: Args<'createSession'>) { return this.store.createSession(...a); }
  session(...a: Args<'session'>) { return this.store.session(...a); }
  endSession(...a: Args<'endSession'>) { return this.store.endSession(...a); }
  addActivity(...a: Args<'addActivity'>) { return this.store.addActivity(...a); }
  activity(...a: Args<'activity'>) { return this.store.activity(...a); }
}

export const ordersFor = (env: Env): Orders => env.ORDERS.getByName('main') as unknown as Orders;
