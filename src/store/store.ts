/**
 * Everything the Worker remembers, in SQLite inside one Durable Object.
 *
 * Every method is synchronous SQL with no outside calls in between, so each one
 * happens all at once: two clicks can never both claim the same order.
 */
import type { EmailAttachment } from '../intake/email-intake';
import { poKey } from '../orders/po-number';
import type { Entry, PoUse, Reading, Review, StoredEmail, StoredFile } from '../orders/types';

export type SqlValue = string | number | null | ArrayBuffer;

/** The part of Durable Object SQL storage we use. Lets tests run it on Node's SQLite. */
export interface Sql {
  exec(query: string, ...values: SqlValue[]): { toArray(): Record<string, any>[] };
}

/**
 * reading    arrived, not read yet
 * waiting    a person has to look
 * creating   approved, being sent to Shopify right now
 * unknown    it may or may not be in Shopify; a person has to look
 * created    the draft order exists
 * rejected   a person said no
 * not_order  Claude says it isn't an order
 */
export type OrderStatus = 'reading' | 'waiting' | 'creating' | 'unknown' | 'created' | 'rejected' | 'not_order';

export interface Order {
  id: number;
  /** Put on the draft order as a tag, so it can be found again. */
  ref: string;
  status: OrderStatus;
  /** Goes up with every change, so a page that is out of date can't approve anything. */
  version: number;
  email: StoredEmail;
  files: StoredFile[];
  reading: Reading | null;
  entry: Entry | null;
  review: Review | null;
  note: string | null;
  draftId: string | null;
  draftName: string | null;
  decidedBy: string | null;
  updated: number;
}

export interface OrderRow {
  id: number;
  status: OrderStatus;
  sender: string;
  subject: string;
  received: string;
  poNumber: string | null;
  buyer: string | null;
  total: number | null;
  currency: string | null;
  stops: number;
  checks: number;
  draftName: string | null;
  note: string | null;
}

export interface NewFile extends Omit<StoredFile, 'id'> {
  bytes: Uint8Array | null;
}

export interface DueOrder {
  order: Order;
  attachments: EmailAttachment[];
  attempt: number;
}

export interface ActivityRow {
  at: number;
  who: string;
  action: string;
}

/** A row in SQLite can hold 2 MB, so files are kept in pieces. */
const PIECE = 1024 * 1024;
/** Creating a draft takes seconds. After this long, the request that did it is gone. */
const CREATING_STUCK_MS = 180_000;
/** Reading can take minutes. If it dies, the order is picked up again after this. */
const READING_LEASE_MS = 12 * 60_000;

const orNull = (json: string | null) => (json === null ? null : JSON.parse(json));

export class OrderStore {
  constructor(private readonly sql: Sql) {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS orders(
        id INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL UNIQUE, ref TEXT NOT NULL UNIQUE, status TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1, email TEXT NOT NULL, attachments TEXT NOT NULL,
        reading TEXT, entry TEXT, review TEXT, po_key TEXT, note TEXT, draft_id TEXT, draft_name TEXT, decided_by TEXT,
        attempts INTEGER NOT NULL DEFAULT 0, due INTEGER, updated INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS orders_by_status ON orders(status, updated);
      CREATE INDEX IF NOT EXISTS orders_by_po ON orders(po_key);
      CREATE TABLE IF NOT EXISTS files(
        id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id),
        name TEXT NOT NULL, kind TEXT NOT NULL, size INTEGER NOT NULL, problem TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS files_by_order ON files(order_id);
      CREATE TABLE IF NOT EXISTS pieces(file_id INTEGER NOT NULL, n INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(file_id, n));
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, email TEXT NOT NULL, csrf TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, who TEXT NOT NULL, action TEXT NOT NULL);`);
  }

  private rows<T>(query: string, ...values: SqlValue[]): T[] {
    return this.sql.exec(query, ...values).toArray() as T[];
  }

  private changed(query: string, ...values: SqlValue[]): boolean {
    return this.rows(`${query} RETURNING 1`, ...values).length > 0;
  }

  // Emails in

  /** Keep an email, once. False when the same event was already here. */
  receive(event: string, ref: string, email: StoredEmail, attachments: EmailAttachment[], now: number): boolean {
    return this.changed(
      "INSERT OR IGNORE INTO orders(event, ref, status, email, attachments, due, updated) VALUES(?, ?, 'reading', ?, ?, ?, ?)",
      event,
      ref,
      JSON.stringify(email),
      JSON.stringify(attachments),
      now,
      now,
    );
  }

  nextDue(): number | null {
    return this.rows<{ due: number | null }>("SELECT MIN(due) AS due FROM orders WHERE status = 'reading'")[0]?.due ?? null;
  }

  /** Take the next email to read. It comes up again later unless the work is finished. */
  takeDue(now: number): DueOrder | null {
    const row = this.rows<{ id: number; attachments: string; attempts: number }>(
      `UPDATE orders SET attempts = attempts + 1, due = ? WHERE id =
       (SELECT id FROM orders WHERE status = 'reading' AND due <= ? ORDER BY due, id LIMIT 1) RETURNING id, attachments, attempts`,
      now + READING_LEASE_MS,
      now,
    )[0];
    return row ? { order: this.order(row.id, now)!, attachments: JSON.parse(row.attachments), attempt: row.attempts } : null;
  }

  tryLater(id: number, due: number): void {
    this.sql.exec("UPDATE orders SET due = ? WHERE id = ? AND status = 'reading'", due, id);
  }

  saveFiles(id: number, files: NewFile[]): void {
    this.sql.exec('DELETE FROM pieces WHERE file_id IN (SELECT id FROM files WHERE order_id = ?)', id);
    this.sql.exec('DELETE FROM files WHERE order_id = ?', id);
    for (const file of files) {
      const { id: fileId } = this.rows<{ id: number }>(
        'INSERT INTO files(order_id, name, kind, size, problem) VALUES(?, ?, ?, ?, ?) RETURNING id',
        id,
        file.name,
        file.kind,
        file.size,
        file.problem,
      )[0];
      for (let n = 0; file.bytes && n * PIECE < file.bytes.length; n++) {
        this.sql.exec('INSERT INTO pieces(file_id, n, bytes) VALUES(?, ?, ?)', fileId, n, file.bytes.slice(n * PIECE, (n + 1) * PIECE).buffer as ArrayBuffer);
      }
    }
  }

  saveReading(id: number, reading: Reading, entry: Entry): void {
    this.sql.exec(
      "UPDATE orders SET reading = ?, entry = ?, po_key = ? WHERE id = ? AND status = 'reading'",
      JSON.stringify(reading),
      JSON.stringify(entry),
      poKey(entry.poNumber),
      id,
    );
  }

  /** The reading is over, one way or another. */
  finishReading(id: number, status: 'waiting' | 'not_order', entry: Entry, review: Review | null, note: string | null, now: number): void {
    this.sql.exec(
      "UPDATE orders SET status = ?, entry = ?, review = ?, note = ?, due = NULL, attachments = '[]', version = version + 1, updated = ? WHERE id = ? AND status = 'reading'",
      status,
      JSON.stringify(entry),
      review && JSON.stringify(review),
      note,
      now,
      id,
    );
  }

  // Review

  order(id: number, now: number): Order | null {
    this.giveUpOnStuck(now);
    const row = this.rows<Record<string, any>>('SELECT * FROM orders WHERE id = ?', id)[0];
    if (!row) return null;
    return {
      id: row.id,
      ref: row.ref,
      status: row.status,
      version: row.version,
      email: JSON.parse(row.email),
      files: this.rows<StoredFile>('SELECT id, name, kind, size, problem FROM files WHERE order_id = ? ORDER BY id', id),
      reading: orNull(row.reading),
      entry: orNull(row.entry),
      review: orNull(row.review),
      note: row.note,
      draftId: row.draft_id,
      draftName: row.draft_name,
      decidedBy: row.decided_by,
      updated: row.updated,
    };
  }

  file(order: number, id: number): { name: string; kind: StoredFile['kind']; bytes: Uint8Array } | null {
    const file = this.rows<{ name: string; kind: StoredFile['kind'] }>('SELECT name, kind FROM files WHERE id = ? AND order_id = ?', id, order)[0];
    const pieces = this.rows<{ bytes: ArrayBuffer }>('SELECT bytes FROM pieces WHERE file_id = ? ORDER BY n', id).map((p) => new Uint8Array(p.bytes));
    if (!file || !pieces.length) return null;
    const bytes = new Uint8Array(pieces.reduce((sum, p) => sum + p.length, 0));
    let at = 0;
    for (const piece of pieces) {
      bytes.set(piece, at);
      at += piece.length;
    }
    return { ...file, bytes };
  }

  /** Save corrections and what they led to, unless someone else changed the order first. */
  saveReview(id: number, version: number, entry: Entry, review: Review | null, note: string | null, now: number): boolean {
    return this.changed(
      "UPDATE orders SET entry = ?, review = ?, note = ?, po_key = ?, version = version + 1, updated = ? WHERE id = ? AND version = ? AND status = 'waiting'",
      JSON.stringify(entry),
      review && JSON.stringify(review),
      note,
      poKey(entry.poNumber),
      now,
      id,
      version,
    );
  }

  /** Other emails here with this PO number that are, or may become, a draft order. */
  usesOfPo(poNumber: string, except: number): PoUse[] {
    const key = poKey(poNumber);
    if (!key) return [];
    return this.rows<{ id: number; status: OrderStatus; email: string; review: string | null; draft_id: string | null; draft_name: string | null }>(
      "SELECT id, status, email, review, draft_id, draft_name FROM orders WHERE po_key = ? AND id <> ? AND status IN ('reading', 'waiting', 'creating', 'unknown', 'created') ORDER BY id",
      key,
      except,
    ).map((row) => {
      const buyer = (orNull(row.review) as Review | null)?.buyer ?? null;
      return {
        kind: 'email',
        id: `email-${row.id}`,
        name: row.draft_name ?? '',
        date: (JSON.parse(row.email) as StoredEmail).receivedAt.slice(0, 10),
        isCancelled: false,
        customerId: buyer?.customerId ?? null,
        companyId: buyer?.companyId ?? null,
        order: { id: row.id, status: row.status === 'reading' || row.status === 'waiting' ? 'open' : 'done', draftId: row.draft_id },
      };
    });
  }

  /**
   * Claim the right to create one draft order. Only one request can get it, and only for
   * the version that was on screen. `knownRepeats` are the orders with the same PO number
   * that were already decided when this one was checked. A new one stops the claim.
   */
  claim(id: number, version: number, who: string, knownRepeats: number[], now: number): boolean {
    const row = this.rows<{ po_key: string | null }>("SELECT po_key FROM orders WHERE id = ? AND version = ? AND status = 'waiting'", id, version)[0];
    if (!row) return false;
    const decided = this.rows<{ id: number }>(
      "SELECT id FROM orders WHERE po_key = ? AND po_key <> '' AND id <> ? AND status IN ('creating', 'unknown', 'created')",
      row.po_key,
      id,
    );
    if (decided.some((other) => !knownRepeats.includes(other.id))) return false;
    this.sql.exec("UPDATE orders SET status = 'creating', decided_by = ?, note = NULL, version = version + 1, updated = ? WHERE id = ?", who, now, id);
    return true;
  }

  finishCreating(id: number, status: 'created' | 'waiting' | 'unknown', draft: { id: string; name: string } | null, note: string | null, now: number): void {
    this.sql.exec(
      "UPDATE orders SET status = ?, draft_id = ?, draft_name = ?, note = ?, version = version + 1, updated = ? WHERE id = ? AND status IN ('creating', 'unknown')",
      status,
      draft?.id ?? null,
      draft?.name ?? null,
      note,
      now,
      id,
    );
  }

  /** If the request that was creating a draft died, nobody knows whether it got through. */
  private giveUpOnStuck(now: number): void {
    this.sql.exec(
      "UPDATE orders SET status = 'unknown', version = version + 1, note = 'The connection was lost while the draft order was being created.' WHERE status = 'creating' AND updated <= ?",
      now - CREATING_STUCK_MS,
    );
  }

  /** Reject, bring back, or settle by hand. `from` guards against a page that is out of date. */
  move(id: number, from: OrderStatus[], to: 'waiting' | 'rejected' | 'created', who: string, now: number): boolean {
    return this.changed(
      `UPDATE orders SET status = ?, decided_by = ?, note = NULL, version = version + 1, updated = ? WHERE id = ? AND status IN (${from.map(() => '?').join(', ')})`,
      to,
      who,
      now,
      id,
      ...from,
    );
  }

  /** Orders in some states, newest first. */
  list(statuses: OrderStatus[], limit: number, now: number): OrderRow[] {
    this.giveUpOnStuck(now);
    return this.rows<Record<string, any>>(
      `SELECT id, status, email, entry, review, draft_name, note FROM orders WHERE status IN (${statuses.map(() => '?').join(', ')}) ORDER BY id DESC LIMIT ?`,
      ...statuses,
      limit,
    ).map((row) => {
      const email = JSON.parse(row.email) as StoredEmail;
      const review = orNull(row.review) as Review | null;
      const entry = orNull(row.entry) as Entry | null;
      return {
        id: row.id,
        status: row.status,
        sender: email.from?.name || email.from?.address || 'Unknown sender',
        subject: email.subject,
        received: email.receivedAt,
        poNumber: entry?.poNumber || null,
        buyer: review?.buyer?.name ?? null,
        total: review?.total ?? null,
        currency: review?.currency ?? null,
        stops: review?.points.filter((p) => p.level === 'stop').length ?? 0,
        checks: review?.points.filter((p) => p.level === 'check').length ?? 0,
        draftName: row.draft_name,
        note: row.note,
      };
    });
  }

  // Sessions (ids are stored as hashes) and the activity log

  createSession(idHash: string, email: string, csrf: string, expires: number, now: number): void {
    this.sql.exec('DELETE FROM sessions WHERE expires <= ?', now);
    this.sql.exec('INSERT INTO sessions(id, email, csrf, expires) VALUES(?, ?, ?, ?)', idHash, email, csrf, expires);
  }

  session(idHash: string, now: number): { email: string; csrf: string } | null {
    return this.rows<{ email: string; csrf: string }>('SELECT email, csrf FROM sessions WHERE id = ? AND expires > ?', idHash, now)[0] ?? null;
  }

  endSession(idHash: string): void {
    this.sql.exec('DELETE FROM sessions WHERE id = ?', idHash);
  }

  addActivity(who: string, action: string, now: number): void {
    this.sql.exec('INSERT INTO activity(at, who, action) VALUES(?, ?, ?)', now, who, action);
  }

  activity(limit: number): ActivityRow[] {
    return this.rows<ActivityRow>('SELECT at, who, action FROM activity ORDER BY id DESC LIMIT ?', limit);
  }
}

/** The store as seen from outside: each call crosses into the Durable Object. */
export type Orders = {
  [K in keyof OrderStore]: OrderStore[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<R> : never;
};

/** The same, for code that already runs next to the store. */
export function asOrders(store: OrderStore): Orders {
  return new Proxy({} as Orders, {
    get: (_, method: keyof OrderStore) =>
      method in store ? async (...args: unknown[]) => (store[method] as (...a: unknown[]) => unknown)(...args) : undefined,
  });
}
