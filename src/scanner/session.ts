/**
 * Continuous scanning session, between the camera's presentation latch (ScanRecognition:
 * one presentation, one read) and the shared store. Pure logic, no DOM: tested in
 * session.test.ts against the in-memory backend.
 *
 * A group is the same product presented again in the same mode within GROUP_WINDOW_MS. Its
 * first presentation sends a `scan`; the next ones only raise the wanted total, sent as an
 * absolute `adjust_scan` once the previous answer is back (several presentations during a
 * request become one correction). Nothing is ever shown as done before its receipt: a group
 * says "sending" until the receipt gives the processed quantity and the confirmed stock.
 * When the server refuses a correction because the reserve moved meanwhile (scan_stale), the
 * presentations not yet counted are sent as a new scan, shown as a new group: none is lost.
 */
import type { MutationReceipt, ReserveSnapshot } from '../backend/contracts';
import type { IntentOutcome, SharedPantryStore, Submitted } from '../backend/store';
import { barcodeIdentity, MAX_QUANTITY } from '../model';
import type { LookupResult, ProductProvider } from '../productInfo';

export const GROUP_WINDOW_MS = 10000;
export const MODE_KEY = 'app-reserve.scan-mode.v1';
/** An unknown code waits this long at most for the shared Open Food Facts slot. */
const LOOKUP_PATIENCE_MS = 20000;

export type Mode = 1 | -1;
export type GroupPhase =
  /** Open Food Facts is being asked for the unknown code's name. */
  | 'lookup'
  /** An intention of the group is queued or on the network. */
  | 'sending'
  /** Sent without an answer: replayed with the same key, never shown as done. */
  | 'uncertain'
  /** Every presentation is confirmed by a receipt. */
  | 'confirmed'
  | 'undoing'
  | 'undone'
  /** Nothing written: the server refused, or the store could not take the request. */
  | 'refused'
  /** Unknown code in Remove mode: nothing written; can be sent to « À compléter ». */
  | 'ignored';
export interface ScanGroup {
  key: string;
  kind: 'known' | 'unknown';
  mode: Mode;
  barcode: string;
  productId: string | null;
  /** Name proposed by Open Food Facts for an unknown code. */
  lookupName?: string;
  /** Presentations wanted in total (×N), what the group should process. */
  wanted: number;
  /** Packages processed according to the last receipt. */
  confirmed: number;
  /** Confirmed stock from the last receipt. */
  stock?: number;
  /** The server scan this group corrects (absent before the first receipt). */
  scan: { id: string; version: number } | null;
  /** The intention in flight, if any. */
  pending: string | null;
  /** What the intention in flight is: an undo never takes new presentations. */
  pendingKind?: 'scan' | 'total' | 'undo' | 'create' | 'aside';
  phase: GroupPhase;
  /** Why the last request was refused (stable server code) and its message. */
  reason?: string;
  message?: string;
  /** Remove mode reached the confirmed stock: further presentations are not counted. */
  limited?: boolean;
  /** The correction can no longer be applied (another write); a new presentation starts a group. */
  closed?: boolean;
  /** The group created its product (unknown code). */
  created?: boolean;
  last: number;
  /** Increases on every change: the toast restarts its timer. */
  revision: number;
}
export interface SessionView {
  mode: Mode;
  /** Most recent first. */
  groups: ScanGroup[];
  /** The group shown in the toast (null once dismissed). */
  current: ScanGroup | null;
  /** Presentations counted in the session (refused, ignored and undone excluded). */
  count: number;
}
export type Feedback = 'add' | 'remove' | 'unknown' | 'refused';
type Store = Pick<
  SharedPantryStore,
  'submitScan' | 'submitScanTotal' | 'submitUndo' | 'submitIncomplete' | 'getSnapshot' | 'subscribe'
>;
export interface SessionOptions {
  store: Store;
  provider?: ProductProvider;
  now?: () => number;
  /** Code read (immediate, says "read", never "saved") or refused (after the answer). */
  feedback?: (kind: Feedback) => void;
  log?: (kind: string, detail?: string) => void;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  id?: () => string;
}

export function readMode(storage?: Pick<Storage, 'getItem'>): Mode {
  try {
    return (storage ?? localStorage).getItem(MODE_KEY) === 'remove' ? -1 : 1;
  } catch {
    return 1;
  }
}

export class ScanSession {
  private groups: ScanGroup[] = [];
  private current: ScanGroup | null = null;
  private mode: Mode;
  private view: SessionView;
  private listeners = new Set<() => void>();
  private unsubscribe: (() => void) | null = null;
  private lookups = new Map<string, AbortController>();
  private disposed = false;
  private sequence = 0;
  private readonly now: () => number;
  constructor(private options: SessionOptions) {
    this.now = options.now ?? (() => Date.now());
    this.mode = readMode(options.storage);
    this.view = this.derive();
    // Uncertain or replayed intentions show on their group.
    this.unsubscribe = options.store.subscribe(() => this.watch());
  }
  getSnapshot = () => this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  /**
   * Stops listening to the store and aborts lookups. The screen calls attach() again when it
   * mounts again (React StrictMode mounts effects twice in development).
   */
  dispose() {
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.lookups.forEach((controller) => controller.abort());
  }
  attach() {
    this.disposed = false;
    this.unsubscribe ??= this.options.store.subscribe(() => this.watch());
  }
  private derive(): SessionView {
    return {
      mode: this.mode,
      groups: [...this.groups],
      current: this.current,
      count: this.groups.reduce(
        (sum, g) =>
          g.phase === 'refused' || g.phase === 'ignored' || g.phase === 'undone'
            ? sum
            : sum + g.wanted,
        0,
      ),
    };
  }
  private publish() {
    if (this.disposed) return;
    this.view = this.derive();
    this.listeners.forEach((listener) => listener());
  }
  private change(group: ScanGroup, patch: Partial<ScanGroup>) {
    Object.assign(group, patch, { revision: group.revision + 1 });
    // Groups are replaced so that React sees a new object.
    const copy = { ...group };
    this.groups = this.groups.map((g) => (g.key === group.key ? copy : g));
    if (this.current?.key === group.key) this.current = copy;
    this.publish();
    return copy;
  }
  /** One live object per group: async continuations hold it, views hold copies. */
  private live = new Map<string, ScanGroup>();
  private log(kind: string, detail?: string) {
    this.options.log?.(kind, detail);
  }
  private snapshot(): ReserveSnapshot | null {
    return this.options.store.getSnapshot().snapshot;
  }
  private findProduct(barcode: string) {
    const products = this.snapshot()?.products ?? [];
    const identity = barcodeIdentity(barcode);
    return (
      products.find((p) => p.barcode === barcode) ??
      products.find((p) => p.barcode && barcodeIdentity(p.barcode) === identity)
    );
  }
  private watch() {
    const view = this.options.store.getSnapshot();
    const queued = new Set(view.queue.map((i) => i.id));
    for (const group of this.live.values()) {
      if (!group.pending || !queued.has(group.pending)) continue;
      const uncertain = view.uncertain?.id === group.pending;
      // An undo without answer stays « Annulation… »: it must not look like a group to extend.
      if (group.pendingKind === 'undo') continue;
      if (uncertain && group.phase !== 'uncertain') this.change(group, { phase: 'uncertain' });
      else if (!uncertain && group.phase === 'uncertain') this.change(group, { phase: 'sending' });
    }
  }

  setMode(mode: Mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    try {
      (this.options.storage ?? localStorage).setItem(MODE_KEY, mode === 1 ? 'add' : 'remove');
    } catch {
      /* The mode still applies to this session. */
    }
    // A group never mixes modes; the toast of the other mode goes.
    if (this.current && this.current.mode !== mode) this.current = null;
    this.log('mode', mode === 1 ? 'add' : 'remove');
    this.publish();
  }
  dismiss() {
    this.current = null;
    this.publish();
  }

  /** One presentation, from the camera latch or the manual entry. */
  present(barcode: string) {
    if (this.disposed) return;
    const at = this.now();
    const mode = this.mode;
    const known = this.findProduct(barcode);
    const identity = barcodeIdentity(barcode);
    const current = this.current && this.live.get(this.current.key);
    const same =
      current &&
      current.mode === mode &&
      current.pendingKind !== 'undo' &&
      !current.closed &&
      at - current.last < GROUP_WINDOW_MS &&
      ['lookup', 'sending', 'uncertain', 'confirmed', 'ignored'].includes(current.phase) &&
      (known
        ? current.productId === known.id
        : current.kind === 'unknown' && barcodeIdentity(current.barcode) === identity);
    this.log('read', barcode);
    if (current && same) {
      if (current.phase === 'ignored' || (current.kind === 'unknown' && current.mode === -1)) {
        this.options.feedback?.('unknown');
        this.change(current, { last: at });
        return;
      }
      if (this.atLimit(current)) {
        this.options.feedback?.('refused');
        this.change(current, { last: at, limited: true });
        return;
      }
      this.options.feedback?.(mode === 1 ? 'add' : 'remove');
      this.change(current, { last: at, wanted: current.wanted + 1 });
      this.sync(current);
      return;
    }
    const group: ScanGroup = {
      key: `g${++this.sequence}`,
      kind: known ? 'known' : 'unknown',
      mode,
      barcode,
      productId: known?.id ?? null,
      wanted: 1,
      confirmed: 0,
      stock: known?.quantity,
      scan: null,
      pending: null,
      phase: known ? 'sending' : mode === 1 ? 'lookup' : 'ignored',
      last: at,
      revision: 0,
    };
    this.groups = [group, ...this.groups];
    this.live.set(group.key, group);
    this.current = { ...group };
    if (known) {
      if (mode === -1 && known.quantity === 0) {
        // Nothing to remove: refused locally, no request (the server would refuse it too).
        this.options.feedback?.('refused');
        this.change(group, {
          phase: 'refused',
          reason: 'stock_insufficient',
          wanted: 0,
          stock: 0,
        });
        return;
      }
      const submitted = this.options.store.submitScan(known.id, mode, 1);
      if (submitted) this.options.feedback?.(mode === 1 ? 'add' : 'remove');
      this.track(group, submitted, 'scan', 1);
    } else {
      this.options.feedback?.('unknown');
      this.publish();
      if (mode === 1) void this.createUnknown(group, 'scan');
    }
  }

  /** Remove mode cannot take more than the stock the group started from. */
  private atLimit(group: ScanGroup) {
    if (group.mode === 1) return group.wanted >= MAX_QUANTITY;
    if (group.stock === undefined) return false;
    const initial = group.stock + group.confirmed;
    return group.wanted >= initial;
  }

  /** The ×N chooser: the total this group should process. */
  setTotal(total: number) {
    const group = this.current && this.live.get(this.current.key);
    if (!group || group.kind !== 'known' || !Number.isSafeInteger(total) || total < 1) return;
    if (!['sending', 'confirmed', 'uncertain'].includes(group.phase) || group.closed) return;
    const limit =
      group.mode === -1 && group.stock !== undefined ? group.stock + group.confirmed : MAX_QUANTITY;
    this.change(group, { wanted: Math.min(total, limit), limited: total > limit });
    this.sync(group);
  }

  /** Undo the whole group: one undo_scan once nothing of the group is in flight. */
  undo() {
    const group = this.current && this.live.get(this.current.key);
    if (!group || group.pending || !group.scan || group.phase !== 'confirmed') return;
    this.change(group, { phase: 'undoing' });
    this.track(group, this.options.store.submitUndo(group.scan, group.productId!), 'undo', 0);
  }

  /** Remove mode, unknown code: put it in « À compléter » with a stock of 0. */
  setAside() {
    const group = this.current && this.live.get(this.current.key);
    if (!group || group.phase !== 'ignored') return;
    this.change(group, { phase: 'lookup', wanted: 0 });
    void this.createUnknown(group, 'aside');
  }

  private sync(group: ScanGroup) {
    if (group.pending || !group.scan || group.closed) return;
    if (!['confirmed', 'sending'].includes(group.phase)) return;
    if (group.wanted === group.confirmed) {
      if (group.phase !== 'confirmed') this.change(group, { phase: 'confirmed' });
      return;
    }
    const total = group.wanted;
    this.track(
      group,
      this.options.store.submitScanTotal(group.scan, total, group.productId!),
      'total',
      total,
    );
  }

  private track(
    group: ScanGroup,
    submitted: Submitted | null,
    kind: 'scan' | 'total' | 'undo' | 'create' | 'aside',
    total: number,
  ) {
    if (!submitted) {
      // Nothing queued: the reserve cannot be written now, or a request is to check.
      const view = this.options.store.getSnapshot();
      this.log('not-sent', kind);
      this.options.feedback?.('refused');
      if (kind === 'total' || kind === 'undo')
        this.change(group, {
          phase: 'confirmed',
          wanted: group.confirmed,
          reason: view.uncertain ? 'uncertain_pending' : 'unavailable',
        });
      else
        this.change(group, {
          phase: 'refused',
          wanted: 0,
          reason: view.uncertain ? 'uncertain_pending' : 'unavailable',
        });
      return;
    }
    this.change(group, {
      pending: submitted.id,
      pendingKind: kind,
      phase: kind === 'undo' ? 'undoing' : 'sending',
      reason: undefined,
      message: undefined,
    });
    this.log('sent', `${kind} ${total}`);
    void submitted.settled.then((outcome) => this.settle(group, kind, total, outcome));
  }

  private settle(
    group: ScanGroup,
    kind: 'scan' | 'total' | 'undo' | 'create' | 'aside',
    total: number,
    outcome: IntentOutcome,
  ) {
    if (this.disposed) return;
    this.log(outcome.status, `${kind} ${outcome.status === 'refused' ? outcome.reason : ''}`);
    if (outcome.status === 'done') {
      const receipt = outcome.receipt as MutationReceipt;
      if (kind === 'undo') {
        this.change(group, {
          pending: null,
          phase: 'undone',
          scan: null,
          confirmed: 0,
          wanted: 0,
          stock: receipt.stock,
        });
        return;
      }
      if (kind === 'aside') {
        this.change(group, {
          pending: null,
          phase: 'confirmed',
          productId: receipt.product_id ?? group.productId,
          created: true,
          stock: receipt.stock ?? 0,
          closed: true,
        });
        return;
      }
      this.change(group, {
        pending: null,
        phase: 'confirmed',
        productId: receipt.product_id ?? group.productId,
        scan: receipt.scan_id
          ? { id: receipt.scan_id, version: receipt.scan_version ?? 1 }
          : group.scan,
        confirmed: receipt.processed ?? total,
        stock: receipt.stock,
        created: group.created || kind === 'create',
      });
      this.sync(group);
      return;
    }
    const reason = outcome.status === 'refused' ? outcome.reason : undefined;
    const code = outcome.status === 'refused' ? outcome.code : undefined;
    if (kind === 'total') {
      const extra = group.wanted - group.confirmed;
      if (code === '40001' || reason === 'scan_stale') {
        // The reserve moved: this scan is final. The uncounted presentations go as a new scan.
        this.change(group, {
          pending: null,
          phase: 'confirmed',
          wanted: group.confirmed,
          closed: true,
          // A lowered total that could not be applied is said, never dropped silently.
          ...(extra < 0 ? { reason: 'scan_stale', message: outcome.message } : {}),
        });
        if (extra > 0) this.split(group, extra);
        return;
      }
      this.options.feedback?.('refused');
      this.change(group, {
        pending: null,
        phase: 'confirmed',
        wanted: group.confirmed,
        limited: reason === 'stock_insufficient' || reason === 'stock_limit',
        reason,
        message: outcome.message,
      });
      return;
    }
    if (kind === 'undo') {
      this.change(group, {
        pending: null,
        phase: 'confirmed',
        closed: true,
        reason: reason ?? 'scan_stale',
        message: outcome.message,
      });
      return;
    }
    if (kind === 'create' && reason === 'barcode_taken') {
      // The other phone created this code meanwhile: scan it as a known product.
      const known = this.findProduct(group.barcode);
      if (known) {
        this.change(group, { kind: 'known', productId: known.id, pending: null, created: false });
        this.track(
          group,
          this.options.store.submitScan(known.id, group.mode, group.wanted),
          'scan',
          group.wanted,
        );
        return;
      }
    }
    this.options.feedback?.('refused');
    this.change(group, {
      pending: null,
      phase: 'refused',
      wanted: 0,
      reason,
      message: outcome.message,
    });
  }

  private split(from: ScanGroup, extra: number) {
    const group: ScanGroup = {
      ...from,
      key: `g${++this.sequence}`,
      wanted: extra,
      confirmed: 0,
      scan: null,
      pending: null,
      phase: 'sending',
      closed: false,
      created: false,
      limited: false,
      revision: 0,
    };
    this.groups = [group, ...this.groups];
    this.live.set(group.key, group);
    if (this.current?.key === from.key) this.current = { ...group };
    this.track(
      group,
      this.options.store.submitScan(group.productId!, group.mode, extra),
      'scan',
      extra,
    );
  }

  private async createUnknown(group: ScanGroup, kind: 'scan' | 'aside') {
    const result = await this.lookup(group.barcode);
    if (this.disposed) return;
    const found = result?.status === 'found' ? result.product : undefined;
    const categories = this.snapshot()?.categories ?? [];
    const category = found?.categoryKey
      ? categories.find((c) => c.key === found.categoryKey)?.id
      : undefined;
    const id = this.options.id?.() ?? crypto.randomUUID();
    if (found?.name) this.change(group, { lookupName: found.name });
    // The code may have been created meanwhile (other phone, or a previous group).
    const known = this.findProduct(group.barcode);
    if (known && kind === 'scan') {
      this.change(group, { kind: 'known', productId: known.id });
      this.track(
        group,
        this.options.store.submitScan(known.id, group.mode, group.wanted),
        'scan',
        group.wanted,
      );
      return;
    }
    const quantity = kind === 'scan' ? group.wanted : 0;
    this.track(
      group,
      this.options.store.submitIncomplete({
        id,
        barcode: group.barcode,
        quantity,
        ...(found?.name ? { name: found.name } : {}),
        ...(found?.brand ? { brand: found.brand } : {}),
        ...(found?.size && found.unit ? { size: found.size, unit: found.unit } : {}),
        ...(category ? { category_id: category } : {}),
        ...(found
          ? {
              off_barcode: found.external.barcode,
              off_image_url: found.external.imageUrl ?? null,
            }
          : {}),
      }),
      kind === 'scan' ? 'create' : 'aside',
      quantity,
    );
    this.change(group, { productId: id });
  }

  /** Open Food Facts, waiting for the shared slot (one lookup every 6 s) when needed. */
  private async lookup(barcode: string): Promise<LookupResult | null> {
    const provider = this.options.provider;
    if (!provider) return null;
    const controller = new AbortController();
    this.lookups.set(barcode, controller);
    const started = this.now();
    try {
      for (;;) {
        const result = await Promise.race([
          provider
            .lookup(barcode, controller.signal)
            .catch((): LookupResult => ({ status: 'unavailable', reason: 'network' })),
          new Promise<LookupResult>((resolve) =>
            setTimeout(() => resolve({ status: 'unavailable', reason: 'network' }), 6500),
          ),
        ]);
        if (controller.signal.aborted) return null;
        const status = provider.getStatus?.();
        const wait = status ? status.until - Date.now() : 0;
        if (
          result.status === 'unavailable' &&
          result.reason === 'cooldown' &&
          wait > 0 &&
          this.now() - started + wait < LOOKUP_PATIENCE_MS
        ) {
          await new Promise((resolve) => setTimeout(resolve, wait + 100));
          if (controller.signal.aborted || this.disposed) return null;
          continue;
        }
        this.log('lookup', `${barcode} ${result.status}`);
        return result;
      }
    } finally {
      this.lookups.delete(barcode);
    }
  }
}
