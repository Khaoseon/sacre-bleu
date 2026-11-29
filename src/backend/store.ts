import type {
  MutationReceipt,
  ProductFields,
  ReserveBackend,
  ReserveCommand,
  ReserveSnapshot,
} from './contracts';
import { backendError, BackendError } from './errors';
import { applyReceipt, patchable } from './receipts';
import {
  autoLineProduct,
  deltaToReach,
  MAX_QUANTITY,
  type PutAwayPlan,
  shoppingLines,
  type Category,
  type Product,
  type ShoppingItem,
  type ShoppingMark,
  type Sort,
  type State,
} from '../model';
import type { PrivateReserveCache } from '../storage';
import { stagePhoto, clearPhotoDrafts } from '../photos';

/** One localStorage key per intention: <prefix><account>:<reserve>:<intention id>. */
export const PENDING_PREFIX = 'app-reserve.pending.v2:';
/** Phase 1 journal (sessionStorage): no longer written, still cleared at sign-out. */
export const LEGACY_PENDING_PREFIX = 'app-reserve.pending.v1:';
/** Well below the 30-day receipt retention: an older intention is given up, never replayed. */
export const INTENT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Taps on ± are grouped into one stock_batch, sent this long after the last tap… */
export const BATCH_QUIET_MS = 400;
/** …and at most this long after the first one. */
export const BATCH_MAX_MS = 1200;
/** Revision polling while the page is visible (usePantry). */
export const POLL_INTERVAL_MS = 4000;
/** A lost poll is not an outage while the server answered this recently. */
const CONTACT_GRACE_MS = 15000;

const UNCERTAIN_RESTING = 'Une demande reste à vérifier. Elle est reprise automatiquement.';
const JOURNAL_UNREADABLE =
  'La demande en attente est illisible. Déconnectez-vous puis reconnectez-vous pour consulter le stock confirmé.';
const JOURNAL_STUCK =
  'Le journal des demandes n’a pas pu être mis à jour. Déconnectez-vous puis reconnectez-vous avant toute modification.';
const FIXED_MISSED =
  'La quantité a changé sur l’autre téléphone pendant « Fixer à N » : vérifiez le stock.';
const JOURNAL_FULL =
  'Impossible de conserver la clé de reprise sur cet appareil. Aucune demande envoyée.';

/**
 * A user intention, journaled before anything is sent. Each step has its idempotency key.
 * Once the current step has been handed to the network (sent), its parameters never change:
 * it is replayed with the same key until a receipt or a refusal settles it.
 */
export interface PendingIntent {
  version: 2;
  id: string;
  createdAt: number;
  steps: { id: string; command: ReserveCommand }[];
  index: number;
  sent: boolean;
  label: string;
  productId?: string;
  scanMode?: 1 | -1;
  localScan?: boolean;
  /** Grouped stock taps (one stock_batch step): absorbs new taps until sent, silent once done. */
  batch?: boolean;
  /** Its screen shows its own outcome (scanner session): no global notice or error. */
  quiet?: boolean;
}
type IntentMeta = Pick<PendingIntent, 'productId' | 'scanMode' | 'localScan' | 'batch' | 'quiet'>;
/**
 * How an intention ended. Final: a receipt, a refusal (nothing written), or a local failure
 * before anything was sent. An intention left without an answer is not final: it stays
 * journaled and is replayed with the same key until one of these happens.
 */
export type IntentOutcome =
  | { status: 'done'; receipt?: MutationReceipt }
  | { status: 'refused'; reason?: string; code?: string; message: string }
  | { status: 'failed'; message: string };
type Signal = IntentOutcome | { status: 'uncertain'; message: string };
/** An accepted intention: its id (queue, view.uncertain) and its final outcome. */
export interface Submitted {
  id: string;
  settled: Promise<IntentOutcome>;
}
export interface SharedScan {
  id: string;
  version: number;
  quantity: number;
  mode: 1 | -1;
  limit: number;
  revision: number;
}
/** Unconfirmed stock movement of one product: never part of the confirmed quantity. */
export interface StockPending {
  delta: number;
  /** Part of it was sent without an answer yet: it may already be on the server. */
  uncertain: boolean;
}
export interface SharedView {
  /** Confirmed state only: a snapshot read, or a receipt applied to the previous one. */
  snapshot: ReserveSnapshot | null;
  status: 'loading' | 'ready' | 'stale' | 'offline' | 'error';
  error: string;
  notice: string;
  syncedAt: number | null;
  cacheError: string;
  scan: SharedScan | null;
  scanInvalidation: string;
  lastProductId: string | null;
  completed: number;
  completionLabel: string;
  /** Journaled intentions not yet settled, in sending order. */
  queue: PendingIntent[];
  /** An intention is on the network. */
  writing: boolean;
  /** First intention sent without an answer: replayed with the same key, never shown as done. */
  uncertain: PendingIntent | null;
  /** Per product: unconfirmed deltas (taps waiting, in flight or to check). */
  stock: Record<string, StockPending>;
  /** Per product: the last refusal, until its next tap. */
  refused: Record<string, string>;
  /** Rows with an unconfirmed intention: shopping ids, auto:<product>, product ids. */
  rows: Record<string, true>;
  /** A scan, scan correction or undo is unconfirmed: the correction controls wait for it. */
  scanPending: boolean;
}
/** A Storage (localStorage in the app); without key/length nothing is reloaded. */
type Journal = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> &
  Partial<Pick<Storage, 'key' | 'length'>>;
class JournalError extends Error {}
/** Refusals that can come from one product of a batch: the others are retried alone. */
const productRefusals = ['stock_insufficient', 'stock_limit', 'product_not_found'];

function readIntent(raw: string, id: string): PendingIntent {
  const saved = JSON.parse(raw) as PendingIntent;
  if (
    saved?.version !== 2 ||
    saved.id !== id ||
    !Number.isSafeInteger(saved.createdAt) ||
    !Array.isArray(saved.steps) ||
    !saved.steps.length ||
    !Number.isInteger(saved.index) ||
    saved.index < 0 ||
    saved.index >= saved.steps.length ||
    typeof saved.sent !== 'boolean' ||
    typeof saved.label !== 'string' ||
    saved.steps.some(
      (s) =>
        typeof s?.id !== 'string' ||
        typeof s.command?.action !== 'string' ||
        typeof s.command.payload !== 'object' ||
        s.command.payload === null,
    )
  )
    throw new Error('Unreadable intention');
  return saved;
}
export function snapshotState(snapshot: ReserveSnapshot, sort: Sort): State {
  const categories: Category[] = (snapshot.categories ?? []).map((c) => ({
    id: c.id,
    key: c.key,
    name: c.name,
    icon: c.icon,
    sortOrder: c.sort_order,
  }));
  const byId = new Map(categories.map((c) => [c.id, c]));
  const marks: ShoppingMark[] = (snapshot.marks ?? []).map((m) => ({
    productId: m.product_id,
    checked: m.checked,
    dismissed: m.dismissed,
    offset: m.quantity_offset,
  }));
  const products: Product[] = snapshot.products.map((p) => ({
    id: p.id,
    name: p.name ?? '',
    incompleteSince: p.incomplete_since ?? undefined,
    barcode: p.barcode ?? undefined,
    barcodes: p.barcodes?.length ? [...p.barcodes] : undefined,
    brand: p.brand ?? undefined,
    size: p.size ?? undefined,
    unit: p.unit ?? undefined,
    category: (p.category_id && byId.get(p.category_id)) || undefined,
    quantity: p.quantity,
    minimum: p.minimum ?? undefined,
    target: p.target ?? undefined,
    updatedAt: p.updated_at,
    privatePhotoPath: p.photo_path ?? undefined,
    privatePhotoVersion: p.photo_version ?? 0,
    external: p.off_barcode
      ? {
          provider: 'open-food-facts',
          barcode: p.off_barcode,
          imageUrl: p.off_image_url ?? undefined,
        }
      : undefined,
  }));
  const items: ShoppingItem[] = snapshot.shopping.map((i) => ({
    id: i.id,
    productId: i.product_id ?? undefined,
    category: (i.category_id && byId.get(i.category_id)) || undefined,
    name: i.name,
    quantity: i.quantity,
    checked: i.checked,
    createdBy: i.created_by ?? undefined,
  }));
  return {
    version: 1,
    revision: snapshot.reserve.revision,
    sort,
    categories,
    products,
    marks,
    shopping: shoppingLines(products, marks, items),
  };
}
export function clearPrivateIntents(storage: Storage) {
  for (const key of Object.keys(storage))
    if (key.startsWith(PENDING_PREFIX) || key.startsWith(LEGACY_PENDING_PREFIX))
      storage.removeItem(key);
}
/**
 * Shared reserve state for one account and one reserve. The confirmed snapshot only changes
 * through a snapshot read or a receipt applied to the snapshot it follows; everything not yet
 * confirmed lives in a journaled queue sent one intention at a time, without locking the app.
 */
export class SharedPantryStore {
  private view: SharedView;
  private listeners = new Set<() => void>();
  private disposed = false;
  private journalBroken = false;
  private brokenMessage = JOURNAL_UNREADABLE;
  private reading: Promise<void> | null = null;
  private polling: Promise<void> | null = null;
  private readonly prefix: string;
  private queue: PendingIntent[] = [];
  /** Intentions sent at least once for their current step without an answer. */
  private uncertain = new Set<string>();
  private inFlight: string | null = null;
  /** Tap times of the unsent batch (memory only: a reloaded batch is sent at once). */
  private taps = new Map<string, { first: number; last: number }>();
  /** First signal of an intention (mutate, flush, resume): uncertain counts. */
  private waiters = new Map<string, ((signal: Signal) => void)[]>();
  /** Final outcome only (submit): survives an answer lost then replayed. */
  private finals = new Map<string, ((outcome: IntentOutcome) => void)[]>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pumping = false;
  /** A fresh read succeeded in this session: a cached copy alone never allows writes. */
  private readOnce = false;
  /** The displayed error comes from a failed read and goes with the next good one. */
  private readFailed = false;
  private lastContact = 0;
  /** « Fixer à N » targets waiting for their batch: checked against the receipt. */
  private fixed = new Map<string, number>();
  private lastCreated = 0;
  constructor(
    readonly backend: ReserveBackend,
    readonly userId: string,
    readonly reserveId: string,
    private journal: Journal,
    private connected: () => boolean = () => navigator.onLine,
    private requestTimeoutMs = 12000,
    private cache?: PrivateReserveCache,
  ) {
    this.prefix = `${PENDING_PREFIX}${userId}:${reserveId}:`;
    let error = '';
    try {
      const keys: string[] = [];
      for (let index = 0; index < (journal.length ?? 0); index++) {
        const key = journal.key?.(index);
        if (key?.startsWith(this.prefix)) keys.push(key);
      }
      const now = Date.now();
      let abandoned = 0;
      for (const key of keys) {
        const raw = journal.getItem(key);
        if (raw === null) continue;
        const intent = readIntent(raw, key.slice(this.prefix.length));
        if (now - intent.createdAt > INTENT_MAX_AGE_MS || intent.createdAt > now + 86_400_000) {
          journal.removeItem(key);
          abandoned++;
          continue;
        }
        this.queue.push(intent);
        if (intent.sent) this.uncertain.add(intent.id);
      }
      this.queue.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
      this.lastCreated = Math.max(0, ...this.queue.map((i) => i.createdAt));
      if (abandoned)
        error =
          'Une demande de plus de 7 jours n’a pas pu être vérifiée : elle est abandonnée. Vérifiez le stock.';
      else if (this.uncertain.size) error = UNCERTAIN_RESTING;
    } catch {
      this.journalBroken = true;
      this.queue = [];
      this.uncertain.clear();
      error = JOURNAL_UNREADABLE;
    }
    const cached = cache?.read(userId, reserveId);
    const head = this.queue[0];
    this.view = {
      snapshot: cached?.snapshot ?? null,
      status: cached ? (this.connected() ? 'stale' : 'offline') : 'loading',
      error,
      notice: '',
      syncedAt: cached?.syncedAt ?? null,
      cacheError: '',
      scan: null,
      scanInvalidation: '',
      lastProductId: head?.localScan || head?.scanMode ? (head.productId ?? null) : null,
      completed: 0,
      completionLabel: '',
      refused: {},
      ...this.derive(),
    };
  }
  getSnapshot = () => this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(patch: Partial<SharedView>) {
    if (this.disposed) return;
    this.view = { ...this.view, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  /** Writes need a fresh read, a connection and a readable journal; never an idle network. */
  get writable() {
    return (
      !this.disposed && !this.journalBroken && this.connected() && this.view.status === 'ready'
    );
  }
  private derive() {
    const stock: Record<string, StockPending> = {};
    const rows: Record<string, true> = {};
    let scanPending = false;
    for (const intent of this.queue) {
      const uncertain = this.uncertain.has(intent.id);
      const move = (id: string, delta: number) => {
        const entry = (stock[id] ??= { delta: 0, uncertain: false });
        entry.delta += delta;
        entry.uncertain ||= uncertain;
      };
      for (const { command } of intent.steps.slice(intent.index))
        switch (command.action) {
          case 'stock_batch':
            for (const entry of command.payload.deltas) move(entry.product_id, entry.delta);
            break;
          case 'scan':
            scanPending = true;
            move(command.payload.product_id, command.payload.delta);
            break;
          case 'stock':
            move(command.payload.product_id, command.payload.delta);
            break;
          case 'adjust_scan':
          case 'undo_scan':
            scanPending = true;
            break;
          case 'create_incomplete':
            rows[command.payload.id ?? intent.id] = true;
            if (command.payload.quantity) scanPending = true;
            break;
          case 'complete_product':
            rows[command.payload.product_id] = true;
            break;
          case 'merge_product':
            rows[command.payload.product_id] = true;
            rows[command.payload.into_id] = true;
            break;
          case 'update_shopping':
          case 'delete_shopping':
            rows[command.payload.shopping_id] = true;
            break;
          case 'mark_shopping':
            rows[`auto:${command.payload.product_id}`] = true;
            break;
          case 'update_product':
          case 'delete_product':
          case 'photo':
          case 'add_barcode':
          case 'remove_barcode':
            rows[command.payload.product_id] = true;
            break;
          case 'put_away':
            // The quantities wait beside the confirmed stock, never added to it.
            for (const entry of command.payload.entries ?? [])
              move(entry.product_id, entry.quantity);
            for (const id of [
              ...(command.payload.items ?? []),
              ...(command.payload.unchecked_items ?? []),
            ])
              rows[id] = true;
            for (const id of [
              ...(command.payload.marks ?? []),
              ...(command.payload.unchecked_marks ?? []),
            ])
              rows[`auto:${id}`] = true;
            break;
        }
    }
    for (const [id, entry] of Object.entries(stock)) if (entry.delta === 0) delete stock[id];
    return {
      queue: [...this.queue],
      writing: this.inFlight !== null,
      uncertain: this.queue.find((i) => this.uncertain.has(i.id)) ?? null,
      stock,
      rows,
      scanPending,
    };
  }
  /** The message that stays while nothing else is reported. */
  private restingError() {
    if (this.journalBroken) return this.brokenMessage;
    return this.queue.some((i) => this.uncertain.has(i.id)) ? UNCERTAIN_RESTING : '';
  }
  private invalidate(snapshot: ReserveSnapshot) {
    if (this.view.scan && snapshot.reserve.revision !== this.view.scan.revision)
      return {
        scan: null,
        scanInvalidation:
          'Une autre modification a invalidé ce scan. Scannez à nouveau pour ajuster.',
      };
    return {};
  }
  private async readConfirmed() {
    const snapshot = await this.bounded(this.backend.getSnapshot(this.reserveId), false);
    if (!snapshot)
      throw new BackendError('Vous n’avez plus accès à cette réserve.', 'rejected', '42501');
    return snapshot;
  }
  /** Writes the offline copy; returns the cache status to publish with the snapshot. */
  private cacheConfirmed(snapshot: ReserveSnapshot, syncedAt: number): Partial<SharedView> {
    if (this.disposed || !this.cache) return {};
    try {
      this.cache.write(this.userId, snapshot, syncedAt);
      return { cacheError: '' };
    } catch {
      return { cacheError: 'La copie hors ligne n’a pas pu être conservée sur cet appareil.' };
    }
  }
  private bounded<T>(request: Promise<T>, write: boolean): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new BackendError(
              write
                ? 'Réponse interrompue. Reprenez la demande pour vérifier son résultat sans la doubler.'
                : 'Actualisation trop lente. Réessayez sans fermer l’application.',
              write ? 'uncertain' : 'unavailable',
            ),
          ),
        this.requestTimeoutMs,
      );
      request.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }
  /** Full read. Skipped while a write is on the network: its receipt brings the next state. */
  refresh = async () => {
    if (this.disposed || this.inFlight) return;
    if (!this.connected()) {
      this.offline();
      return;
    }
    if (this.reading) return this.reading;
    this.reading = (async () => {
      try {
        const snapshot = await this.readConfirmed();
        if (this.disposed || this.inFlight) return;
        const syncedAt = Date.now();
        this.lastContact = syncedAt;
        this.readOnce = true;
        const current = this.view.snapshot;
        const fresher = !current || snapshot.reserve.revision >= current.reserve.revision;
        const error = this.readFailed ? this.restingError() : this.view.error;
        this.readFailed = false;
        this.publish({
          ...(fresher
            ? { snapshot, ...this.cacheConfirmed(snapshot, syncedAt), ...this.invalidate(snapshot) }
            : {}),
          status: this.connected() ? 'ready' : 'offline',
          syncedAt,
          error,
        });
        if (this.queue.length) this.kick();
      } catch (error) {
        if (this.disposed || this.inFlight) return;
        this.failRead(error);
      } finally {
        this.reading = null;
      }
    })();
    return this.reading;
  };
  private failRead(error: unknown) {
    const failure = backendError(error);
    if (failure.code === '42501') {
      try {
        this.cache?.clear();
      } catch {
        this.publish({
          cacheError:
            'L’effacement de la copie privée a échoué. Effacez les données de ce site dans le navigateur.',
        });
      }
    }
    this.readFailed = true;
    this.publish({
      status: this.connected() ? (this.view.snapshot ? 'stale' : 'error') : 'offline',
      error: failure.message,
      ...(failure.code === '42501' ? { snapshot: null, scan: null } : {}),
    });
  }
  /**
   * Light synchronization: the revision alone (a few bytes), the snapshot only when it moved.
   * Also retries an intention left without an answer.
   */
  poll = async () => {
    if (this.disposed) return;
    if (!this.connected()) {
      this.offline();
      return;
    }
    if (!this.readOnce) return this.refresh();
    // Retries an intention without answer, and restarts a queue stopped by a lost network.
    if (this.queue.length) this.kick();
    if (this.inFlight || this.reading || this.polling) return;
    this.polling = (async () => {
      try {
        const revision = await this.bounded(this.backend.getRevision(this.reserveId), false);
        if (this.disposed) return;
        this.lastContact = Date.now();
        const known = this.view.snapshot?.reserve.revision;
        if (revision === null || known === undefined || revision > known) await this.refresh();
        else if (this.view.status !== 'ready' || this.readFailed) {
          const error = this.readFailed ? this.restingError() : this.view.error;
          this.readFailed = false;
          this.publish({ status: this.connected() ? 'ready' : 'offline', error });
        }
      } catch (error) {
        if (this.disposed || this.inFlight) return;
        // One lost answer on a mobile network is not an outage.
        if (Date.now() - this.lastContact < CONTACT_GRACE_MS) return;
        this.failRead(error);
      } finally {
        this.polling = null;
      }
    })();
    return this.polling;
  };
  offline = () => {
    this.readFailed = true;
    this.publish({ status: 'offline', error: 'Hors ligne. Les modifications sont suspendues.' });
  };
  dispose() {
    clearPhotoDrafts(this.userId, this.reserveId);
    if (this.timer) clearTimeout(this.timer);
    this.disposed = true;
    this.listeners.clear();
    for (const id of new Set([...this.waiters.keys(), ...this.finals.keys()]))
      this.resolve(id, { status: 'failed', message: '' });
    this.view = {
      ...this.view,
      snapshot: null,
      scan: null,
      queue: [],
      uncertain: null,
      stock: {},
      rows: {},
    };
  }
  private create(commands: ReserveCommand[], label: string, meta: IntentMeta): PendingIntent {
    // Strictly increasing: the journal keeps the sending order across a reload.
    const createdAt = Math.max(Date.now(), this.lastCreated + 1);
    this.lastCreated = createdAt;
    const steps = commands.map((command) => ({ id: crypto.randomUUID(), command }));
    return { version: 2, id: steps[0].id, createdAt, steps, index: 0, sent: false, label, ...meta };
  }
  /**
   * The journaled copy of an intention. Every tab of the account shares the journal: another
   * tab may have adopted an unsent batch after a reload, sent it (sent: true) or settled it
   * (entry gone). null when absent or unreadable.
   */
  private stored(intent: PendingIntent): PendingIntent | null {
    try {
      const raw = this.journal.getItem(this.prefix + intent.id);
      return raw === null ? null : readIntent(raw, intent.id);
    } catch {
      return null;
    }
  }
  private save(intent: PendingIntent) {
    this.journal.setItem(this.prefix + intent.id, JSON.stringify(intent));
  }
  private drop(intent: PendingIntent) {
    this.queue = this.queue.filter((i) => i.id !== intent.id);
    this.uncertain.delete(intent.id);
    this.taps.delete(intent.id);
    try {
      this.journal.removeItem(this.prefix + intent.id);
    } catch {
      // A settled intention left in the journal would be replayed after a reload.
      this.journalBroken = true;
      this.brokenMessage = JOURNAL_STUCK;
    }
  }
  private wait(id: string) {
    return new Promise<boolean>((resolve) =>
      this.waiters.set(id, [
        ...(this.waiters.get(id) ?? []),
        (signal) => resolve(signal.status === 'done'),
      ]),
    );
  }
  private final(id: string) {
    return new Promise<IntentOutcome>((resolve) =>
      this.finals.set(id, [...(this.finals.get(id) ?? []), resolve]),
    );
  }
  private resolve(id: string, signal: Signal) {
    const waiting = this.waiters.get(id);
    this.waiters.delete(id);
    waiting?.forEach((resolve) => resolve(signal));
    if (signal.status === 'uncertain') return;
    const finals = this.finals.get(id);
    this.finals.delete(id);
    finals?.forEach((resolve) => resolve(signal));
  }
  private kick() {
    if (!this.pumping) void this.pump();
  }
  private arm(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.kick();
    }, ms);
  }
  private dueIn(intent: PendingIntent) {
    const taps = this.taps.get(intent.id);
    if (!taps) return 0;
    return Math.min(taps.last + BATCH_QUIET_MS, taps.first + BATCH_MAX_MS) - Date.now();
  }
  /** Sends the queue in order, one intention at a time; stops on an intention without answer. */
  private async pump() {
    if (this.pumping || this.disposed) return;
    this.pumping = true;
    try {
      for (;;) {
        // A read already in flight must finish before a receipt is applied.
        if (this.reading) await this.reading;
        if (this.polling) await this.polling;
        const head = this.queue[0];
        if (this.disposed || !head || !this.readOnce || this.journalBroken) return;
        if (!this.connected()) {
          this.offline();
          return;
        }
        // Taps keep joining the batch until its window closes or another intention waits.
        if (head.batch && !head.sent && this.queue.length === 1) {
          const wait = this.dueIn(head);
          if (wait > 0) {
            this.arm(wait);
            return;
          }
        }
        if ((await this.send(head)) === 'uncertain') return;
      }
    } finally {
      this.pumping = false;
    }
  }
  private async send(intent: PendingIntent): Promise<'done' | 'refused' | 'uncertain'> {
    let receipt: MutationReceipt | undefined;
    let confirmed: Partial<SharedView> = {};
    try {
      for (let index = intent.index; index < intent.steps.length; index++) {
        if (!intent.sent) {
          // Another tab may have changed or sent this entry: its journaled copy wins.
          const stored = this.stored(intent);
          if (stored?.index === intent.index) {
            intent.steps = stored.steps;
            intent.sent = stored.sent;
          } else if (!stored) intent.sent = true; // Settled by another tab: replay only.
        }
        const step = intent.steps[index];
        if (!intent.sent) {
          // Journaled as sent BEFORE the network: from now on only a replay may follow.
          intent.sent = true;
          try {
            this.save(intent);
          } catch {
            intent.sent = false;
            throw new JournalError();
          }
        }
        this.inFlight = intent.id;
        this.taps.delete(intent.id);
        this.publish(this.derive());
        receipt = await this.bounded(
          this.backend.execute(step.id, this.reserveId, step.command),
          true,
        );
        if (this.disposed) return 'uncertain';
        if (intent.productId && receipt.product_id && receipt.product_id !== intent.productId)
          throw new BackendError(
            'Résultat incohérent avec la demande locale. Reprenez pour vérifier.',
            'uncertain',
          );
        confirmed = await this.absorb(receipt);
        if (this.disposed) return 'uncertain';
        if (index + 1 < intent.steps.length) {
          this.publish(confirmed);
          intent.index = index + 1;
          intent.sent = false;
          try {
            this.save(intent);
          } catch {
            /* A reload replays the confirmed step with its own key: harmless. */
          }
        }
      }
    } catch (error) {
      this.inFlight = null;
      if (this.disposed) return 'uncertain';
      if (error instanceof JournalError) {
        this.drop(intent);
        const message =
          intent.index > 0
            ? 'Demande enregistrée en partie : la suite n’a pas été envoyée faute de place sur cet appareil. Vérifiez la fiche.'
            : JOURNAL_FULL;
        this.publish({ ...this.derive(), error: message });
        this.resolve(intent.id, { status: 'failed', message });
        return 'refused';
      }
      const failure = backendError(error, true);
      if (failure.kind === 'rejected') {
        await this.refuse(intent, failure);
        return 'refused';
      }
      this.uncertain.add(intent.id);
      this.publish({
        ...this.derive(),
        error: intent.quiet ? this.restingError() : failure.message,
      });
      this.resolve(intent.id, { status: 'uncertain', message: failure.message });
      return 'uncertain';
    }
    this.inFlight = null;
    this.complete(intent, receipt!, confirmed);
    return 'done';
  }
  /**
   * The confirmed state after a receipt: patch N → N+1, or a current read. Returned, not
   * published, so that the new value and the end of its intention appear together.
   */
  private async absorb(receipt: MutationReceipt): Promise<Partial<SharedView>> {
    const current = this.view.snapshot;
    let snapshot = current;
    // A known revision at or after the receipt already contains the write.
    if (!current || receipt.revision > current.reserve.revision) {
      if (current && patchable(current, receipt)) snapshot = applyReceipt(current, receipt);
      else {
        // Even a replayed receipt is followed by a CURRENT snapshot, never a historical one.
        try {
          snapshot = await this.readConfirmed();
        } catch {
          snapshot = null;
        }
        if (!snapshot || snapshot.reserve.revision < receipt.revision)
          throw new BackendError(
            'Demande reçue, mais actualisation interrompue. Reprenez pour vérifier le résultat.',
            'uncertain',
          );
      }
    }
    if (this.disposed || !snapshot) return {};
    const syncedAt = Date.now();
    this.lastContact = syncedAt;
    return {
      snapshot,
      status: this.connected() ? 'ready' : 'offline',
      syncedAt,
      ...(snapshot !== current ? this.cacheConfirmed(snapshot, syncedAt) : {}),
      ...this.invalidate(snapshot),
    };
  }
  private complete(
    intent: PendingIntent,
    receipt: MutationReceipt,
    confirmed: Partial<SharedView>,
  ) {
    const wasUncertain = this.uncertain.has(intent.id);
    this.drop(intent);
    if (intent.batch || intent.quiet) {
      // Grouped taps are silent: the row shows the confirmed value without its pending delta.
      // A quiet intention's screen reads its receipt from the outcome.
      const missed = this.missedTargets(intent, confirmed.snapshot ?? this.view.snapshot);
      this.publish({
        ...confirmed,
        ...this.derive(),
        ...(wasUncertain ? { error: this.restingError() } : {}),
        // The other phone moved the stock meanwhile: the delta did not give N. Said, not hidden.
        ...(missed ? { error: FIXED_MISSED } : {}),
      });
      this.resolve(intent.id, { status: 'done', receipt });
      return;
    }
    let scan: SharedScan | null = null;
    let scanInvalidation = this.view.scan
      ? 'Une autre modification a invalidé ce scan. Scannez à nouveau pour ajuster.'
      : this.view.scanInvalidation;
    const revision = (confirmed.snapshot ?? this.view.snapshot)?.reserve.revision;
    if (receipt.scan_id && receipt.cancelled)
      scanInvalidation = 'Dernier scan annulé. Scannez à nouveau pour traiter des exemplaires.';
    else if (
      receipt.scan_id &&
      intent.scanMode &&
      receipt.processed !== undefined &&
      receipt.stock !== undefined &&
      receipt.scan_version !== undefined
    ) {
      if (receipt.revision === revision) {
        const initial = receipt.stock - intent.scanMode * receipt.processed;
        scan = {
          id: receipt.scan_id,
          version: receipt.scan_version,
          quantity: receipt.processed,
          mode: intent.scanMode,
          limit: intent.scanMode === 1 ? MAX_QUANTITY - initial : initial,
          revision: receipt.revision,
        };
        scanInvalidation = '';
      } else
        scanInvalidation = 'La réserve a déjà changé depuis ce scan. Son ajustement est désactivé.';
    }
    this.publish({
      ...confirmed,
      ...this.derive(),
      scan,
      scanInvalidation,
      error: this.restingError(),
      notice: intent.label,
      lastProductId:
        intent.localScan || intent.scanMode || receipt.scan_id
          ? (intent.productId ?? this.view.lastProductId)
          : this.view.lastProductId,
      completed: this.view.completed + 1,
      completionLabel: intent.label,
    });
    this.resolve(intent.id, { status: 'done', receipt });
  }
  /** « Fixer à N » targets of this batch whose confirmed quantity is not N (none: null). */
  private missedTargets(intent: PendingIntent, snapshot: ReserveSnapshot | null) {
    if (!intent.batch || !this.fixed.size || this.queue.some((i) => i.batch)) return null;
    let missed = false;
    for (const [id, target] of [...this.fixed]) {
      const row = snapshot?.products.find((p) => p.id === id);
      this.fixed.delete(id);
      if (row && row.quantity !== target) missed = true;
    }
    return missed || null;
  }
  /** A refusal is final: nothing was written. The intention leaves and the state is reread. */
  private async refuse(intent: PendingIntent, failure: BackendError) {
    const step = intent.steps[intent.index];
    const deltas = step.command.action === 'stock_batch' ? step.command.payload.deltas : [];
    // A refused batch shows « Refusé » on its rows: its « Fixer à N » targets are void.
    for (const entry of deltas) this.fixed.delete(entry.product_id);
    if (intent.batch && deltas.length > 1 && productRefusals.includes(failure.reason ?? '')) {
      // stock_batch is all or none: each product is retried alone to isolate the refused one.
      const singles = deltas.map((entry) => ({
        ...this.create([{ action: 'stock_batch', payload: { deltas: [entry] } }], intent.label, {
          batch: true,
        }),
        createdAt: intent.createdAt,
      }));
      try {
        singles.forEach((single) => this.save(single));
        this.drop(intent);
        this.queue = [...singles, ...this.queue];
        this.publish(this.derive());
        this.resolve(intent.id, {
          status: 'refused',
          reason: failure.reason,
          code: failure.code,
          message: failure.message,
        });
        return;
      } catch {
        for (const single of singles) this.drop(single);
      }
    }
    this.drop(intent);
    const message =
      intent.index > 0 && step.command.action === 'photo'
        ? 'La fiche a été enregistrée, mais la photo n’a pas été modifiée par cette demande. Actualisez avant de réessayer.'
        : intent.index > 0 && intent.steps[0].command.action === 'create_product'
          ? `${failure.message} La fiche créée est conservée. Fermez ce formulaire puis scannez son code pour réessayer le mouvement.`
          : failure.message;
    const refused = { ...this.view.refused };
    // An expired or reused key says nothing about the product: only its message is shown.
    if (!['request_expired', 'idempotency_key_reused'].includes(failure.reason ?? ''))
      for (const { command } of intent.steps.slice(intent.index))
        if (command.action === 'stock_batch')
          for (const entry of command.payload.deltas) refused[entry.product_id] = message;
        else if (command.action === 'stock' || command.action === 'scan')
          refused[command.payload.product_id] = message;
    this.publish({
      ...this.derive(),
      refused,
      error: intent.quiet ? this.restingError() : message,
      ...(intent.batch
        ? {}
        : {
            scan: null,
            scanInvalidation:
              failure.code === '40001' ? failure.message : this.view.scanInvalidation,
          }),
    });
    // The caller learns the refusal once the confirmed state has been read again.
    await this.refresh();
    if (!intent.quiet) this.publish({ error: message });
    this.resolve(intent.id, {
      status: 'refused',
      reason: failure.reason,
      code: failure.code,
      message,
    });
  }
  /**
   * « Fixer à N » : the difference with the confirmed quantity plus what is pending, sent as
   * a delta through the same batch as the ± taps (never as an absolute value).
   */
  setStock(p: Pick<Product, 'id'>, target: number): boolean {
    const confirmed = this.view.snapshot?.products.find((x) => x.id === p.id);
    if (!confirmed || !Number.isSafeInteger(target) || target < 0 || target > MAX_QUANTITY)
      return false;
    const delta = deltaToReach(confirmed.quantity, this.view.stock[p.id]?.delta ?? 0, target);
    if (delta === 0) return true;
    if (!this.changeStock(p, delta)) return false;
    this.fixed.set(p.id, target);
    return true;
  }
  /**
   * One tap on ± (or a direct quantity): joins the batch not sent yet (one delta per product),
   * or starts the next one. Accepted only within 0…9999 of the confirmed quantity plus what is
   * already pending.
   */
  changeStock(p: Pick<Product, 'id'>, delta: number): boolean {
    if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > MAX_QUANTITY) return false;
    // A later tap changes what was asked: the « Fixer à N » check no longer applies.
    this.fixed.delete(p.id);
    if (!this.writable) {
      this.publish({ error: 'Actualisez la réserve avant de la modifier.' });
      return false;
    }
    const confirmed = this.view.snapshot?.products.find((x) => x.id === p.id);
    if (!confirmed) return false;
    const next = confirmed.quantity + (this.view.stock[p.id]?.delta ?? 0) + delta;
    if (next < 0 || next > MAX_QUANTITY) return false;
    const tail = this.queue.at(-1);
    let open: PendingIntent | null =
      tail?.batch && !tail.sent && tail.steps[0].command.action === 'stock_batch' ? tail : null;
    if (open) {
      // Sent or settled by another tab: frozen, it will only be replayed; start a new batch.
      const stored = this.stored(open);
      if (!stored || stored.sent) {
        open.sent = true;
        open = null;
      } else open.steps = stored.steps;
    }
    const previous = open
      ? (open.steps[0].command.payload as { deltas: { product_id: string; delta: number }[] })
          .deltas
      : [];
    const deltas = previous.some((entry) => entry.product_id === p.id)
      ? previous
          .map((entry) =>
            entry.product_id === p.id ? { ...entry, delta: entry.delta + delta } : entry,
          )
          .filter((entry) => entry.delta !== 0)
      : [...previous, { product_id: p.id, delta }];
    const command: ReserveCommand = { action: 'stock_batch', payload: { deltas } };
    const intent: PendingIntent = open
      ? { ...open, steps: [{ id: open.steps[0].id, command }] }
      : this.create([command], 'Quantité mise à jour.', { batch: true });
    try {
      if (!deltas.length) this.journal.removeItem(this.prefix + intent.id);
      else this.save(intent);
    } catch {
      this.publish({ error: JOURNAL_FULL });
      return false;
    }
    if (!deltas.length) {
      this.drop(intent);
      this.resolve(intent.id, { status: 'done' }); // Nothing left to send: settled.
    } else if (open) this.queue = [...this.queue.slice(0, -1), intent];
    else this.queue = [...this.queue, intent];
    const now = Date.now();
    const taps = this.taps.get(intent.id);
    if (deltas.length) this.taps.set(intent.id, { first: taps?.first ?? now, last: now });
    const { [p.id]: _, ...refused } = this.view.refused;
    this.publish({ ...this.derive(), refused, error: this.restingError(), notice: '' });
    this.kick();
    return true;
  }
  /**
   * Any other intention: journaled, queued, settled by its receipt. Refused while another
   * intention awaits its answer, so that a retry by the user cannot double it.
   */
  async mutate(
    commands: ReserveCommand[],
    label: string,
    meta: Omit<IntentMeta, 'batch'> = {},
  ): Promise<boolean> {
    if (!this.writable || this.view.uncertain) {
      this.publish({
        error: this.view.uncertain
          ? 'Reprenez la demande en attente avant une nouvelle action.'
          : 'Actualisez la réserve avant de la modifier.',
      });
      return false;
    }
    if (!commands.length) return true;
    const intent = this.create(commands, label, meta);
    try {
      this.save(intent);
    } catch {
      this.publish({ error: JOURNAL_FULL });
      return false;
    }
    this.queue = [...this.queue, intent];
    const settled = this.wait(intent.id);
    this.publish({ ...this.derive(), error: this.restingError(), notice: '' });
    this.kick();
    return settled;
  }
  /**
   * Same gate and journal as mutate, for a screen that shows its own outcome (quiet): null
   * when refused before anything is queued (view.error says why, unless quiet), otherwise
   * the intention id and its final outcome, which waits through lost answers and replays.
   */
  submit(commands: ReserveCommand[], label: string, meta: Omit<IntentMeta, 'batch'> = {}) {
    if (!this.writable || this.view.uncertain || !commands.length) {
      if (!meta.quiet && commands.length)
        this.publish({
          error: this.view.uncertain
            ? 'Reprenez la demande en attente avant une nouvelle action.'
            : 'Actualisez la réserve avant de la modifier.',
        });
      return null;
    }
    const intent = this.create(commands, label, meta);
    try {
      this.save(intent);
    } catch {
      this.publish({ error: JOURNAL_FULL });
      return null;
    }
    this.queue = [...this.queue, intent];
    const settled = this.final(intent.id);
    this.publish({ ...this.derive(), ...(meta.quiet ? {} : { error: this.restingError() }) });
    this.kick();
    return { id: intent.id, settled } satisfies Submitted;
  }
  /** Scanner session: one or more presentations of a product, as one scan. */
  submitScan(productId: string, mode: 1 | -1, quantity = 1) {
    return this.submit(
      [{ action: 'scan', payload: { product_id: productId, delta: mode * quantity } }],
      mode === 1 ? 'Un exemplaire ajouté.' : 'Un exemplaire retiré.',
      { productId, scanMode: mode, quiet: true },
    );
  }
  /** Scanner session: the wanted total of a scan of this device (absolute correction). */
  submitScanTotal(scan: { id: string; version: number }, quantity: number, productId: string) {
    return this.submit(
      [
        {
          action: 'adjust_scan',
          payload: { scan_id: scan.id, expected_version: scan.version, quantity },
        },
      ],
      'Quantité du scan mise à jour.',
      { productId, quiet: true },
    );
  }
  /** Scanner session: undoes a scan (and the product it created, if still incomplete). */
  submitUndo(scan: { id: string; version: number }, productId: string) {
    return this.submit(
      [{ action: 'undo_scan', payload: { scan_id: scan.id, expected_version: scan.version } }],
      'Dernier scan annulé.',
      { productId, quiet: true },
    );
  }
  /** An unknown code enters « À compléter »; quantity above 0 is a scan of N. */
  submitIncomplete(
    payload: Extract<ReserveCommand, { action: 'create_incomplete' }>['payload'] & { id: string },
  ) {
    return this.submit([{ action: 'create_incomplete', payload }], 'Produit mis de côté.', {
      productId: payload.id,
      quiet: true,
    });
  }
  completeProduct(
    payload: Extract<ReserveCommand, { action: 'complete_product' }>['payload'],
  ): Promise<boolean> {
    return this.mutate([{ action: 'complete_product', payload }], 'Produit complété.', {
      productId: payload.product_id,
    });
  }
  /** Light household photo alone (the completion sheet), without touching the other fields. */
  async savePhoto(
    product: Pick<Product, 'id' | 'privatePhotoPath' | 'privatePhotoVersion'>,
    data: string,
  ) {
    if (!this.writable) return false;
    const hash = await stagePhoto(this.userId, this.reserveId, data);
    return this.mutate(
      [
        {
          action: 'photo',
          payload: {
            product_id: product.id,
            expected_path: product.privatePhotoPath ?? null,
            expected_version: product.privatePhotoVersion ?? 0,
            hash,
          },
        },
      ],
      'Photo enregistrée.',
      { productId: product.id },
    );
  }
  /** Removes the household photo (the image falls back to OFF, then to the category icon). */
  removePhoto(product: Pick<Product, 'id' | 'privatePhotoPath' | 'privatePhotoVersion'>) {
    return this.mutate(
      [
        {
          action: 'photo',
          payload: {
            product_id: product.id,
            expected_path: product.privatePhotoPath ?? null,
            expected_version: product.privatePhotoVersion ?? 0,
            hash: null,
          },
        },
      ],
      'Photo retirée.',
      { productId: product.id },
    );
  }
  /** « C'est un produit que j'ai déjà » : the incomplete product joins an existing one. */
  mergeProduct(productId: string, intoId: string): Promise<boolean> {
    return this.mutate(
      [{ action: 'merge_product', payload: { product_id: productId, into_id: intoId } }],
      'Produits réunis.',
      { productId: intoId },
    );
  }
  /**
   * Sends grouped taps without waiting for the window and resolves once the queue is empty:
   * true when everything was confirmed, false at the first refusal or intention left
   * without an answer (it stays journaled). For leaving a screen, and for tests.
   */
  async flush(): Promise<boolean> {
    while (!this.disposed && this.queue.length) {
      if (!this.readOnce || this.journalBroken || !this.connected()) return false;
      const head = this.queue[0];
      this.taps.delete(head.id);
      const settled = this.wait(head.id);
      this.kick();
      if (!(await settled)) return false;
    }
    return !this.disposed;
  }
  /** Sends the first intention now (an uncertain one is replayed with its key). */
  resume = async (): Promise<boolean> => {
    const head = this.queue[0];
    if (this.disposed || !head) return false;
    if (!this.connected()) {
      this.offline();
      return false;
    }
    if (!this.readOnce) await this.refresh();
    if (!this.readOnce || this.journalBroken) return false;
    const settled = this.wait(head.id);
    this.kick();
    return settled;
  };
  scanProduct(productId: string, mode: 1 | -1) {
    return this.mutate(
      [{ action: 'scan', payload: { product_id: productId, delta: mode } }],
      mode === 1 ? 'Un exemplaire ajouté.' : 'Un exemplaire retiré.',
      { productId, scanMode: mode, localScan: true },
    );
  }
  /** Corrections wait for the previous one: each needs the scan version it produced. */
  adjustScan(delta: 1 | -1) {
    const scan = this.view.scan;
    if (!scan || this.view.scanPending) return Promise.resolve(false);
    return this.mutate(
      [
        {
          action: 'adjust_scan',
          payload: {
            scan_id: scan.id,
            expected_version: scan.version,
            quantity: scan.quantity + delta,
          },
        },
      ],
      'Quantité du scan mise à jour.',
      { productId: this.view.lastProductId ?? undefined, scanMode: scan.mode },
    );
  }
  undoScan() {
    const scan = this.view.scan;
    if (!scan || this.view.scanPending) return Promise.resolve(false);
    return this.mutate(
      [{ action: 'undo_scan', payload: { scan_id: scan.id, expected_version: scan.version } }],
      'Dernier scan annulé.',
      { productId: this.view.lastProductId ?? undefined },
    );
  }
  async saveProduct(product: Product, existing: boolean, fromScan = false, mode: 1 | -1 = 1) {
    if (!this.writable) return false;
    // Same rule as the database check, reported before any request.
    if (!product.name.trim()) {
      this.publish({ error: 'Donnez un nom au produit.', notice: '' });
      return false;
    }
    // Retrying a form after a rejected photo must not recreate or rescan the
    // product whose earlier metadata/scan steps have already committed.
    existing = existing || !!this.view.snapshot?.products.some((p) => p.id === product.id);
    const photoHash =
      typeof product.photoChange === 'string'
        ? await stagePhoto(this.userId, this.reserveId, product.photoChange)
        : null;
    if (!this.writable) return false;
    const fields = {
      name: product.name.trim(),
      barcode: product.barcode ?? null,
      brand: product.brand ?? null,
      size: product.size ?? null,
      unit: product.size ? (product.unit ?? null) : null,
      category_id: product.category?.id ?? null,
      minimum: product.minimum ?? null,
      target: product.minimum === undefined ? null : (product.target ?? null),
      // Omit new fields for legacy/manual products: compatible with phase 3 Cloud until approval.
      ...(product.external
        ? {
            off_barcode: product.external.barcode,
            off_image_url: product.external.imageUrl ?? null,
          }
        : {}),
    };
    const commands: ReserveCommand[] = existing
      ? [{ action: 'update_product', payload: { product_id: product.id, ...fields } }]
      : [
          {
            action: 'create_product',
            payload: {
              id: product.id,
              ...fields,
              initial_quantity: fromScan && mode === 1 ? 0 : product.quantity,
            },
          },
        ];
    if (!existing && fromScan && mode === 1 && product.quantity > 0)
      commands.push({
        action: 'scan',
        payload: { product_id: product.id, delta: product.quantity },
      });
    if (product.photoChange !== undefined)
      commands.push({
        action: 'photo',
        payload: {
          product_id: product.id,
          expected_path: product.privatePhotoPath ?? null,
          expected_version: product.privatePhotoVersion ?? 0,
          hash: photoHash,
        },
      });
    return this.mutate(commands, 'Produit enregistré.', {
      productId: product.id,
      localScan: fromScan,
      scanMode: fromScan && mode === 1 && product.quantity > 0 ? mode : undefined,
    });
  }
  deleteProduct(id: string) {
    return this.mutate(
      [{ action: 'delete_product', payload: { product_id: id } }],
      'Produit supprimé.',
    );
  }
  addShopping(name: string, quantity: number, productId?: string) {
    return this.mutate(
      [{ action: 'add_shopping', payload: { name, quantity, product_id: productId ?? null } }],
      'Article ajouté aux courses.',
    );
  }
  /** A computed line (auto:<product>) is checked or corrected through its mark. */
  updateShopping(id: string, patch: { checked?: boolean; quantity?: number }) {
    const product = autoLineProduct(id);
    return this.mutate(
      [
        product
          ? { action: 'mark_shopping', payload: { product_id: product, ...patch } }
          : { action: 'update_shopping', payload: { shopping_id: id, ...patch } },
      ],
      'Courses mises à jour.',
    );
  }
  /**
   * Checking a line or changing its quantity from the shopping screen: quiet, the line shows
   * its own pending state (view.rows) and nothing is shown as done before the receipt.
   */
  submitShopping(
    id: string,
    patch: { checked?: boolean; quantity?: number; category_id?: string | null },
  ) {
    const product = autoLineProduct(id);
    const { category_id, ...line } = patch;
    return this.submit(
      [
        product
          ? { action: 'mark_shopping', payload: { product_id: product, ...line } }
          : {
              action: 'update_shopping',
              payload: {
                shopping_id: id,
                ...line,
                ...('category_id' in patch ? { category_id } : {}),
              },
            },
      ],
      'Courses mises à jour.',
      { quiet: true },
    );
  }
  /** Removing a computed line dismisses it until the stock comes back up. */
  deleteShopping(id: string) {
    const product = autoLineProduct(id);
    return this.mutate(
      [
        product
          ? { action: 'mark_shopping', payload: { product_id: product, dismissed: true } }
          : { action: 'delete_shopping', payload: { shopping_id: id } },
      ],
      'Article supprimé.',
    );
  }
  clearChecked() {
    return this.mutate([{ action: 'clear_checked', payload: {} }], 'Articles cochés retirés.');
  }
  /**
   * « Ranger les courses » : one put_away (one transaction, one revision). Quiet: the screen
   * shows « Rangement… » and its own final outcome, after a lost answer replayed too.
   */
  submitPutAway(plan: PutAwayPlan) {
    const payload = Object.fromEntries(
      Object.entries(plan).filter(([, list]) => (list as unknown[]).length),
    ) as PutAwayPlan;
    return this.submit([{ action: 'put_away', payload }], 'Courses rangées.', { quiet: true });
  }
  /** Threshold and target from the product sheet: quiet, the sheet shows its own state. */
  submitThresholds(productId: string, minimum: number | null, target: number | null, quiet = true) {
    return this.submit(
      [
        {
          action: 'update_product',
          payload: { product_id: productId, minimum, target: minimum === null ? null : target },
        },
      ],
      'Seuil enregistré.',
      { productId, quiet },
    );
  }
  /** Name, brand, package or category from the product sheet: quiet, shown on the sheet. */
  submitProductUpdate(
    productId: string,
    fields: Partial<Pick<ProductFields, 'name' | 'brand' | 'size' | 'unit' | 'category_id'>>,
  ) {
    return this.submit(
      [{ action: 'update_product', payload: { product_id: productId, ...fields } }],
      'Produit enregistré.',
      { productId, quiet: true },
    );
  }
  addBarcode(productId: string, barcode: string) {
    return this.mutate(
      [{ action: 'add_barcode', payload: { product_id: productId, barcode } }],
      'Code-barres ajouté.',
      { productId },
    );
  }
  removeBarcode(productId: string, barcode: string) {
    return this.mutate(
      [{ action: 'remove_barcode', payload: { product_id: productId, barcode } }],
      'Code-barres retiré.',
      { productId },
    );
  }
  /** The first name shown on the manual lines this account adds. */
  setMemberName(name: string | null) {
    return this.mutate(
      [{ action: 'set_member_name', payload: { name: name?.trim() || null } }],
      'Prénom enregistré.',
    );
  }
}
