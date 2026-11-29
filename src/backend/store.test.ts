import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BATCH_MAX_MS,
  BATCH_QUIET_MS,
  clearPrivateIntents,
  INTENT_MAX_AGE_MS,
  LEGACY_PENDING_PREFIX,
  PENDING_PREFIX,
  SharedPantryStore,
  type PendingIntent,
} from './store';
import { BackendError } from './errors';
import type { MutationReceipt, ReserveBackend, ReserveSnapshot } from './contracts';
import { ScanRecognition } from '../model';
type Row = ReserveSnapshot['products'][number];
const product = (id: string, quantity: number): Row => ({
  id,
  reserve_id: 'r',
  name: id,
  barcode: null,
  brand: null,
  size: null,
  unit: null,
  category_id: null,
  photo_path: null,
  photo_version: 0,
  off_barcode: null,
  off_image_url: null,
  stock_version: 1,
  quantity,
  minimum: null,
  target: null,
  updated_at: '',
});
const snapshot = (revision = 1, products: Row[] = []): ReserveSnapshot => ({
  reserve: { id: 'r', name: 'Réserve', owner_id: 'u', revision, created_at: '', updated_at: '' },
  members: [],
  categories: [],
  marks: [],
  products,
  shopping: [],
});
/** Receipt of a stock write, with its changed rows (what the server sends). */
const moved = (revision: number, ...products: Row[]): MutationReceipt => ({
  revision,
  changes: {
    products,
    marks: [],
    shopping: [],
    categories: [],
    removed: { products: [], shopping: [], categories: [] },
  },
});
const refusal = (reason: string) => new BackendError(reason, 'rejected', '23514', reason);
function storage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
}
function setup(requestTimeoutMs = 12000, initial = snapshot()) {
  const journal = storage();
  const data = journal.data;
  const execute = vi.fn<ReserveBackend['execute']>().mockResolvedValue({ revision: 2 });
  const getSnapshot = vi.fn<ReserveBackend['getSnapshot']>().mockResolvedValue(initial);
  const getRevision = vi.fn<ReserveBackend['getRevision']>().mockResolvedValue(1);
  const backend = { execute, getSnapshot, getRevision } as unknown as ReserveBackend;
  let online = true;
  const store = new SharedPantryStore(backend, 'u', 'r', journal, () => online, requestTimeoutMs);
  return {
    store,
    backend,
    execute,
    getSnapshot,
    getRevision,
    data,
    journal,
    disconnect: () => {
      online = false;
    },
    reconnect: () => {
      online = true;
    },
  };
}
const command = { action: 'stock', payload: { product_id: 'p', delta: 1 } } as const;
/** Lets queued intentions, receipts and reads settle. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
afterEach(() => {
  vi.useRealTimers();
});
describe('camera intentions through the existing shared store', () => {
  it('bounds a hung polling read, ignores its late result and resumes scanning without a reload', async () => {
    const f = setup(20);
    await f.store.refresh();
    let late!: (value: ReserveSnapshot) => void;
    f.getSnapshot.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          late = resolve;
        }),
    );
    const polling = f.store.refresh();
    f.execute.mockResolvedValue({ revision: 2, product_id: 'local' });
    f.getSnapshot.mockResolvedValue(snapshot(2));
    const mutation = f.store.scanProduct('local', 1);
    await polling;
    expect(await mutation).toBe(true);
    late(snapshot(1));
    await Promise.resolve();
    expect(f.store.getSnapshot().snapshot?.reserve.revision).toBe(2);
    expect(f.store.getSnapshot().lastProductId).toBe('local');
    expect(f.store.writable).toBe(true);
  });
  it('keeps the local scan identity after a remote revision and a local catalogue edit', async () => {
    const f = setup();
    await f.store.refresh();
    f.execute.mockResolvedValue({
      revision: 2,
      product_id: 'local',
      scan_id: 'scan',
      processed: 1,
      stock: 1,
      scan_version: 1,
    });
    f.getSnapshot.mockResolvedValue(snapshot(3));
    expect(await f.store.scanProduct('local', 1)).toBe(true);
    expect(f.store.getSnapshot().scan).toBeNull();
    expect(f.store.getSnapshot().lastProductId).toBe('local');
    f.execute.mockResolvedValue({ revision: 3, product_id: 'edited' });
    await f.store.saveProduct(
      { id: 'edited', name: 'Autre produit', quantity: 0, updatedAt: '' },
      true,
    );
    expect(f.store.getSnapshot().lastProductId).toBe('local');
  });
  it('does not publish a mismatched receipt as a different local product', async () => {
    const f = setup();
    await f.store.refresh();
    f.execute.mockResolvedValue({ revision: 2, product_id: 'remote' });
    expect(await f.store.scanProduct('local', 1)).toBe(false);
    expect(f.store.getSnapshot().lastProductId).toBeNull();
    expect(f.store.getSnapshot().completed).toBe(0);
    expect(f.store.getSnapshot().uncertain).not.toBeNull();
  });
  it('retains an uncertain write key after timeout; late receipt cannot trigger a second success', async () => {
    const f = setup(20);
    await f.store.refresh();
    let late!: (value: { revision: number; product_id: string }) => void;
    f.execute.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          late = resolve;
        }),
    );
    expect(await f.store.scanProduct('local', 1)).toBe(false);
    const key = f.execute.mock.calls[0][0];
    expect(f.store.getSnapshot().uncertain).not.toBeNull();
    late({ revision: 2, product_id: 'local' });
    await Promise.resolve();
    expect(f.store.getSnapshot().completed).toBe(0);
    f.execute.mockResolvedValue({ revision: 2, product_id: 'local' });
    f.getSnapshot.mockResolvedValue(snapshot(2));
    expect(await f.store.resume()).toBe(true);
    expect(f.execute.mock.calls[1][0]).toBe(key);
    expect(f.store.getSnapshot().completed).toBe(1);
  });
  it('queues a second intention without a global lock; success needs receipt AND coherent read', async () => {
    const f = setup();
    await f.store.refresh();
    let releaseReceipt!: (value: { revision: number }) => void;
    let releaseSnapshot!: (value: ReserveSnapshot) => void;
    f.execute.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseReceipt = resolve;
        }),
    );
    f.getSnapshot.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseSnapshot = resolve;
        }),
    );
    const first = f.store.scanProduct('p', 1);
    await settle();
    expect(f.store.getSnapshot().writing).toBe(true);
    expect(f.store.getSnapshot().notice).toBe('');
    expect(f.store.writable).toBe(true);
    const second = f.store.scanProduct('p', 1);
    await settle();
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.store.getSnapshot().queue).toHaveLength(2);
    releaseReceipt({ revision: 2 });
    await vi.waitFor(() => expect(releaseSnapshot).toBeTypeOf('function'));
    expect(f.store.getSnapshot().completed).toBe(0);
    expect(f.store.getSnapshot().snapshot?.reserve.revision).toBe(1);
    const confirmed = snapshot(2);
    confirmed.shopping = [
      {
        id: 's',
        reserve_id: 'r',
        product_id: 'p',
        category_id: null,
        name: 'Produit',
        quantity: 0,
        checked: true,
        version: 2,
        created_at: '',
        updated_at: '',
      },
    ];
    releaseSnapshot(confirmed);
    expect(await first).toBe(true);
    expect(f.store.getSnapshot().snapshot?.shopping[0]).toMatchObject({
      quantity: 0,
      checked: true,
    });
    expect(await second).toBe(true);
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.execute.mock.calls[0][0]).not.toBe(f.execute.mock.calls[1][0]);
    expect(f.store.getSnapshot().completed).toBe(2);
    expect(f.data.size).toBe(0);
  });
  it('recovers an uncertain scan with the same key; mode changes only affect the next intention', async () => {
    const f = setup();
    await f.store.refresh();
    const recognition = new ScanRecognition();
    const code = '4006381333931';
    [0, 150, 300].forEach((time) => recognition.observe(code, time));
    f.execute.mockRejectedValueOnce(new BackendError('Réponse perdue', 'uncertain'));
    expect(await f.store.scanProduct('p', 1)).toBe(false);
    const pendingId = f.execute.mock.calls[0][0];
    expect(await f.store.scanProduct('p', -1)).toBe(false);
    expect(f.execute).toHaveBeenCalledOnce();
    recognition.suspend();
    f.execute.mockResolvedValue({
      revision: 2,
      scan_id: 'scan',
      scan_version: 1,
      processed: 1,
      stock: 1,
    });
    f.getSnapshot.mockResolvedValue(snapshot(2));
    expect(await f.store.resume()).toBe(true);
    expect(f.execute.mock.calls[1]).toEqual([
      pendingId,
      'r',
      { action: 'scan', payload: { product_id: 'p', delta: 1 } },
    ]);
    expect(f.store.getSnapshot().scan?.mode).toBe(1);
    for (let time = 6000; time < 9000; time += 150)
      expect(recognition.observe(code, time)).toBeNull();
    // Explicit repeat bypasses camera recognition, with its own idempotency key and current mode.
    recognition.hold(code);
    await f.store.scanProduct('p', -1);
    expect(f.execute.mock.calls[2][0]).not.toBe(pendingId);
    expect(f.execute.mock.calls[2][2]).toEqual({
      action: 'scan',
      payload: { product_id: 'p', delta: -1 },
    });
  });
});
describe('shared store: confirmation and idempotent recovery', () => {
  it('does not announce success before both RPC and current snapshot', async () => {
    const f = setup();
    await f.store.refresh();
    let release!: (value: { revision: number }) => void;
    f.execute.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const result = f.store.mutate([command], 'Fait');
    await settle();
    expect(f.store.getSnapshot().writing).toBe(true);
    expect(f.store.getSnapshot().notice).toBe('');
    release({ revision: 2 });
    f.getSnapshot.mockResolvedValue(snapshot(2));
    expect(await result).toBe(true);
    expect(f.store.getSnapshot().snapshot?.reserve.revision).toBe(2);
    expect(f.store.getSnapshot().notice).toBe('Fait');
    expect(f.data.size).toBe(0);
  });
  it('keeps the exact UUID and parameters after an uncertain write, including reload', async () => {
    const f = setup();
    await f.store.refresh();
    f.execute.mockRejectedValueOnce(new BackendError('Interrupted', 'uncertain'));
    expect(await f.store.mutate([command], 'Fait')).toBe(false);
    expect(f.store.getSnapshot().notice).toBe('');
    expect(await f.store.mutate([command], 'Autre')).toBe(false);
    f.store.dispose();
    const restored = new SharedPantryStore(f.backend, 'u', 'r', f.journal, () => true);
    expect(restored.getSnapshot().uncertain?.steps[0].command).toEqual(command);
    await restored.refresh();
    f.getSnapshot.mockResolvedValue(snapshot(2));
    expect(await restored.resume()).toBe(true);
    expect(f.execute.mock.calls[1]).toEqual(f.execute.mock.calls[0]);
    expect(f.execute).toHaveBeenCalledTimes(2);
  });
  it('replays the same request if snapshot reload failed after a successful RPC', async () => {
    const f = setup();
    await f.store.refresh();
    f.getSnapshot.mockRejectedValueOnce(new Error('network'));
    expect(await f.store.mutate([command], 'Fait')).toBe(false);
    expect(f.store.getSnapshot().uncertain).not.toBeNull();
    f.getSnapshot.mockResolvedValue(snapshot(2));
    expect(await f.store.resume()).toBe(true);
    expect(f.execute.mock.calls[1]).toEqual(f.execute.mock.calls[0]);
  });
  it('does not announce success if the snapshot is older than the committed receipt', async () => {
    const f = setup();
    await f.store.refresh();
    f.execute.mockResolvedValue({ revision: 3 });
    f.getSnapshot.mockResolvedValue(snapshot(2));
    expect(await f.store.mutate([command], 'Fait')).toBe(false);
    expect(f.store.getSnapshot().notice).toBe('');
    expect(f.store.getSnapshot().snapshot?.reserve.revision).toBe(1);
    expect(f.store.getSnapshot().uncertain).not.toBeNull();
    f.getSnapshot.mockResolvedValue(snapshot(3));
    expect(await f.store.resume()).toBe(true);
    expect(f.execute.mock.calls[1]).toEqual(f.execute.mock.calls[0]);
  });
  it('does not repeat confirmed earlier steps of an unknown product chain', async () => {
    const f = setup();
    await f.store.refresh();
    f.execute
      .mockResolvedValueOnce({ revision: 2 })
      .mockRejectedValueOnce(new BackendError('interrupted', 'uncertain'))
      .mockResolvedValueOnce({ revision: 3 });
    f.getSnapshot.mockResolvedValue(snapshot(2));
    const create = {
      action: 'create_product',
      payload: { id: 'p', name: 'Inconnu', initial_quantity: 0 },
    } as const;
    expect(await f.store.mutate([create, command], 'Produit enregistré.')).toBe(false);
    expect(f.store.getSnapshot().snapshot?.reserve.revision).toBe(2);
    expect(f.store.getSnapshot().queue[0].index).toBe(1);
    await f.store.resume();
    expect(f.execute.mock.calls.map((call) => call[2].action)).toEqual([
      'create_product',
      'stock',
      'stock',
    ]);
    expect(f.execute.mock.calls[1][0]).toBe(f.execute.mock.calls[2][0]);
  });
  it('invalidates a scan when another revision arrives, without changing quantities itself', async () => {
    const f = setup();
    await f.store.refresh();
    f.execute.mockResolvedValue({
      revision: 2,
      scan_id: 'scan',
      scan_version: 1,
      processed: 1,
      stock: 4,
    });
    f.getSnapshot.mockResolvedValue(snapshot(2));
    await f.store.scanProduct('p', 1);
    expect(f.store.getSnapshot().scan?.limit).toBe(9996);
    f.getSnapshot.mockResolvedValue(snapshot(3));
    await f.store.refresh();
    expect(f.store.getSnapshot().scan).toBeNull();
    expect(f.store.getSnapshot().scanInvalidation).toContain('invalidé');
  });
  it('uses absolute adjusted totals and the latest server scan version', async () => {
    const f = setup();
    await f.store.refresh();
    f.execute
      .mockResolvedValueOnce({
        revision: 2,
        scan_id: 'scan',
        scan_version: 1,
        processed: 1,
        stock: 4,
      })
      .mockResolvedValueOnce({
        revision: 3,
        scan_id: 'scan',
        scan_version: 2,
        processed: 2,
        stock: 5,
      })
      .mockResolvedValueOnce({
        revision: 4,
        scan_id: 'scan',
        scan_version: 3,
        processed: 1,
        stock: 4,
      })
      .mockResolvedValueOnce({ revision: 5, scan_id: 'scan', cancelled: true });
    f.getSnapshot
      .mockResolvedValueOnce(snapshot(2))
      .mockResolvedValueOnce(snapshot(3))
      .mockResolvedValueOnce(snapshot(4))
      .mockResolvedValueOnce(snapshot(5));
    await f.store.scanProduct('p', 1);
    await f.store.adjustScan(1);
    await f.store.adjustScan(-1);
    await f.store.undoScan();
    expect(f.execute.mock.calls.slice(1).map((call) => call[2].payload)).toEqual([
      { scan_id: 'scan', expected_version: 1, quantity: 2 },
      { scan_id: 'scan', expected_version: 2, quantity: 1 },
      { scan_id: 'scan', expected_version: 3 },
    ]);
    expect(new Set(f.execute.mock.calls.map((call) => call[0])).size).toBe(4);
    expect(f.store.getSnapshot().scan).toBeNull();
  });
  it('refuses offline writes and keeps last success timestamp when a read fails', async () => {
    const f = setup();
    await f.store.refresh();
    const time = f.store.getSnapshot().syncedAt;
    f.getSnapshot.mockRejectedValue(new Error('network'));
    await f.store.refresh();
    expect(f.store.getSnapshot().status).toBe('stale');
    expect(f.store.getSnapshot().syncedAt).toBe(time);
    f.disconnect();
    expect(await f.store.mutate([command], 'Fait')).toBe(false);
    expect(f.execute).not.toHaveBeenCalled();
  });
  it('keeps pending intents isolated by user and reserve', async () => {
    const f = setup();
    await f.store.refresh();
    f.execute.mockRejectedValueOnce(new Error('network'));
    await f.store.mutate([command], 'Fait');
    expect(new SharedPantryStore(f.backend, 'u', 'r', f.journal).getSnapshot().queue).toHaveLength(
      1,
    );
    expect(
      new SharedPantryStore(f.backend, 'other', 'r', f.journal).getSnapshot().queue,
    ).toHaveLength(0);
    expect(
      new SharedPantryStore(f.backend, 'u', 'other', f.journal).getSnapshot().queue,
    ).toHaveLength(0);
  });
  it('does not publish a delayed private read after disposal', async () => {
    const f = setup();
    let release!: (value: ReserveSnapshot) => void;
    f.getSnapshot.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const listener = vi.fn();
    f.store.subscribe(listener);
    const read = f.store.refresh();
    f.store.dispose();
    release(snapshot());
    await read;
    expect(f.store.getSnapshot().snapshot).toBeNull();
    expect(listener).not.toHaveBeenCalled();
  });
  it('refuses a blank product name before any request', async () => {
    const f = setup();
    await f.store.refresh();
    const product = { id: 'p', name: '  ', quantity: 0, updatedAt: '' };
    expect(await f.store.saveProduct(product, false)).toBe(false);
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.store.getSnapshot().error).toBe('Donnez un nom au produit.');
    expect(f.store.writable).toBe(true);
  });
  it('coalesces simultaneous refreshes', async () => {
    const f = setup();
    await Promise.all([f.store.refresh(), f.store.refresh(), f.store.refresh()]);
    expect(f.getSnapshot).toHaveBeenCalledTimes(1);
  });
  it('removes private retry intents at sign-out without touching theme or sort', () => {
    const entries: Record<string, unknown> = {
      [PENDING_PREFIX + 'u:r:x']: '{}',
      [LEGACY_PENDING_PREFIX + 'u:r']: '{}',
      'app-reserve.language.v1': 'en',
      'app-reserve.theme.v1': 'dark',
      'app-reserve.sort.v1': 'recent',
    };
    entries.removeItem = (key: string) => {
      delete entries[key];
    };
    clearPrivateIntents(entries as unknown as Storage);
    expect(entries[PENDING_PREFIX + 'u:r:x']).toBeUndefined();
    expect(entries[LEGACY_PENDING_PREFIX + 'u:r']).toBeUndefined();
    expect(entries['app-reserve.language.v1']).toBe('en');
    expect(entries['app-reserve.theme.v1']).toBe('dark');
    expect(entries['app-reserve.sort.v1']).toBe('recent');
  });
  it('blocks new writes with an unreadable retry journal, even after a successful refresh', async () => {
    const f = setup();
    f.journal.setItem(`${PENDING_PREFIX}u:r:x`, 'broken');
    const store = new SharedPantryStore(f.backend, 'u', 'r', f.journal, () => true);
    await store.refresh();
    expect(store.writable).toBe(false);
    expect(store.getSnapshot().error).toContain('illisible');
    expect(await store.mutate([command], 'Fait')).toBe(false);
    expect(f.execute).not.toHaveBeenCalled();
  });
  it('removes the previous snapshot when access is explicitly denied', async () => {
    const f = setup();
    await f.store.refresh();
    f.getSnapshot.mockRejectedValue(new BackendError('Accès refusé', 'rejected', '42501'));
    await f.store.refresh();
    expect(f.store.getSnapshot().snapshot).toBeNull();
    expect(f.store.writable).toBe(false);
  });
  it('does not write if the recovery journal cannot be saved', async () => {
    const f = setup();
    const broken = {
      ...f.journal,
      setItem: () => {
        throw new Error('quota');
      },
    };
    const store = new SharedPantryStore(f.backend, 'u', 'r', broken, () => true);
    await store.refresh();
    expect(await store.mutate([command], 'Fait')).toBe(false);
    expect(f.execute).not.toHaveBeenCalled();
  });
  it('clears rejected commands, refreshes and explicitly invalidates a conflicting scan', async () => {
    const f = setup();
    await f.store.refresh();
    f.execute.mockRejectedValueOnce(new BackendError('Scan périmé', 'rejected', '40001'));
    expect(await f.store.mutate([command], 'Fait')).toBe(false);
    expect(f.store.getSnapshot().queue).toEqual([]);
    expect(f.store.getSnapshot().error).toBe('Scan périmé');
    expect(f.store.getSnapshot().scanInvalidation).toBe('Scan périmé');
  });
});
describe('grouped taps (P5), receipts and light polling', () => {
  it('groups rapid taps into one stock_batch, never summed into the confirmed value', async () => {
    vi.useFakeTimers();
    const f = setup(12000, snapshot(1, [product('p', 1)]));
    await f.store.refresh();
    f.execute.mockResolvedValue(moved(2, product('p', 7)));
    for (let tap = 0; tap < 6; tap++) {
      expect(f.store.changeStock({ id: 'p' }, 1)).toBe(true);
      await vi.advanceTimersByTimeAsync(150);
    }
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.store.getSnapshot().stock.p).toEqual({ delta: 6, uncertain: false });
    expect(f.store.getSnapshot().snapshot?.products[0].quantity).toBe(1);
    await vi.advanceTimersByTimeAsync(BATCH_QUIET_MS);
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.execute.mock.calls[0][2]).toEqual({
      action: 'stock_batch',
      payload: { deltas: [{ product_id: 'p', delta: 6 }] },
    });
    await settle();
    expect(f.store.getSnapshot().snapshot?.products[0].quantity).toBe(7);
    expect(f.store.getSnapshot().stock).toEqual({});
    // Revision N+1 with its changes: applied, no second read.
    expect(f.getSnapshot).toHaveBeenCalledOnce();
    expect(f.store.getSnapshot().notice).toBe('');
    expect(f.data.size).toBe(0);
  });
  it('sends at most 1.2 s after the first tap of a continuous series', async () => {
    vi.useFakeTimers();
    const f = setup(12000, snapshot(1, [product('p', 0)]));
    await f.store.refresh();
    f.execute.mockResolvedValue(moved(2, product('p', 4)));
    for (let elapsed = 0; elapsed < BATCH_MAX_MS; elapsed += 300) {
      f.store.changeStock({ id: 'p' }, 1);
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.execute.mock.calls[0][2].payload).toEqual({ deltas: [{ product_id: 'p', delta: 4 }] });
  });
  it('keeps taps made while a batch is on the network for the next batch', async () => {
    vi.useFakeTimers();
    const f = setup(12000, snapshot(1, [product('p', 0)]));
    await f.store.refresh();
    let release!: (value: MutationReceipt) => void;
    f.execute.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    f.execute.mockResolvedValueOnce(moved(3, product('p', 5)));
    f.store.changeStock({ id: 'p' }, 1);
    f.store.changeStock({ id: 'p' }, 1);
    await vi.advanceTimersByTimeAsync(BATCH_QUIET_MS);
    expect(f.execute).toHaveBeenCalledOnce();
    for (let tap = 0; tap < 3; tap++) f.store.changeStock({ id: 'p' }, 1);
    expect(f.store.getSnapshot().stock.p.delta).toBe(5);
    release(moved(2, product('p', 2)));
    await settle();
    expect(f.store.getSnapshot().snapshot?.products[0].quantity).toBe(2);
    expect(f.store.getSnapshot().stock.p.delta).toBe(3);
    await vi.advanceTimersByTimeAsync(BATCH_QUIET_MS);
    expect(f.execute.mock.calls.map((call) => call[2].payload)).toEqual([
      { deltas: [{ product_id: 'p', delta: 2 }] },
      { deltas: [{ product_id: 'p', delta: 3 }] },
    ]);
    expect(f.store.getSnapshot().snapshot?.products[0].quantity).toBe(5);
    expect(f.store.getSnapshot().stock).toEqual({});
  });
  it('refuses a tap below zero or above 9999 counting what is already pending', async () => {
    const f = setup(12000, snapshot(1, [product('p', 1), product('q', 9999)]));
    await f.store.refresh();
    expect(f.store.changeStock({ id: 'p' }, -1)).toBe(true);
    expect(f.store.changeStock({ id: 'p' }, -1)).toBe(false);
    expect(f.store.changeStock({ id: 'q' }, 1)).toBe(false);
    // +1 then -1 before sending: nothing left to send.
    expect(f.store.changeStock({ id: 'p' }, 1)).toBe(true);
    expect(f.store.getSnapshot().queue).toEqual([]);
    expect(f.data.size).toBe(0);
  });
  it('shows a refused batch as refused and returns to the confirmed value', async () => {
    vi.useFakeTimers();
    const f = setup(12000, snapshot(1, [product('p', 2)]));
    await f.store.refresh();
    f.execute.mockRejectedValueOnce(refusal('stock_insufficient'));
    f.store.changeStock({ id: 'p' }, -1);
    expect(f.store.getSnapshot().stock.p.delta).toBe(-1);
    await vi.advanceTimersByTimeAsync(BATCH_QUIET_MS);
    await settle();
    const view = f.store.getSnapshot();
    expect(view.stock).toEqual({});
    expect(view.refused.p).toBe('stock_insufficient');
    expect(view.error).toBe('stock_insufficient');
    expect(view.snapshot?.products[0].quantity).toBe(2);
    expect(f.getSnapshot).toHaveBeenCalledTimes(2);
    expect(f.data.size).toBe(0);
    // The next tap on that row clears its refusal.
    f.store.changeStock({ id: 'p' }, 1);
    expect(f.store.getSnapshot().refused).toEqual({});
  });
  it('retries a refused multi-product batch product by product to isolate the refusal', async () => {
    vi.useFakeTimers();
    const f = setup(12000, snapshot(1, [product('p', 1), product('q', 1)]));
    await f.store.refresh();
    f.execute
      .mockRejectedValueOnce(refusal('stock_insufficient'))
      .mockResolvedValueOnce(moved(2, product('p', 2)))
      .mockRejectedValueOnce(refusal('stock_insufficient'));
    f.store.changeStock({ id: 'p' }, 1);
    f.store.changeStock({ id: 'q' }, -1);
    await vi.advanceTimersByTimeAsync(BATCH_QUIET_MS);
    await settle();
    expect(f.execute.mock.calls.map((call) => call[2].payload)).toEqual([
      {
        deltas: [
          { product_id: 'p', delta: 1 },
          { product_id: 'q', delta: -1 },
        ],
      },
      { deltas: [{ product_id: 'p', delta: 1 }] },
      { deltas: [{ product_id: 'q', delta: -1 }] },
    ]);
    expect(new Set(f.execute.mock.calls.map((call) => call[0])).size).toBe(3);
    expect(Object.keys(f.store.getSnapshot().refused)).toEqual(['q']);
    expect(f.store.getSnapshot().queue).toEqual([]);
  });
  it('journals an unsent batch at each tap: it survives a reload and is sent once', async () => {
    const f = setup(12000, snapshot(1, [product('p', 0)]));
    await f.store.refresh();
    f.store.changeStock({ id: 'p' }, 1);
    f.store.changeStock({ id: 'p' }, 1);
    f.store.dispose();
    expect(f.execute).not.toHaveBeenCalled();
    const [saved] = [...f.data.values()].map((raw) => JSON.parse(raw) as PendingIntent);
    expect(saved).toMatchObject({ sent: false, batch: true });
    f.execute.mockResolvedValue(moved(2, product('p', 2)));
    const restored = new SharedPantryStore(f.backend, 'u', 'r', f.journal, () => true);
    expect(restored.getSnapshot().uncertain).toBeNull();
    await restored.refresh();
    await vi.waitFor(() => expect(f.data.size).toBe(0));
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.execute.mock.calls[0][0]).toBe(saved.steps[0].id);
    expect(f.execute.mock.calls[0][2].payload).toEqual({ deltas: [{ product_id: 'p', delta: 2 }] });
  });
  it('replays an uncertain batch after a reload with the same key, applied once', async () => {
    vi.useFakeTimers();
    const f = setup(12000, snapshot(1, [product('p', 0)]));
    await f.store.refresh();
    f.execute.mockRejectedValueOnce(new BackendError('Interrompu', 'uncertain'));
    f.store.changeStock({ id: 'p' }, 1);
    await vi.advanceTimersByTimeAsync(BATCH_QUIET_MS);
    expect(f.store.getSnapshot().stock.p).toEqual({ delta: 1, uncertain: true });
    // Stock taps stay accepted behind it (each one retries it); other actions wait.
    f.execute.mockRejectedValue(new BackendError('Interrompu', 'uncertain'));
    expect(f.store.changeStock({ id: 'p' }, 1)).toBe(true);
    await settle();
    expect(await f.store.addShopping('Sel', 1)).toBe(false);
    f.store.dispose();
    vi.useRealTimers();
    const restored = new SharedPantryStore(f.backend, 'u', 'r', f.journal, () => true);
    expect(restored.getSnapshot().queue.map((i) => i.sent)).toEqual([true, false]);
    // The server had applied the first one: the replay returns its historical receipt.
    const before = f.execute.mock.calls.length;
    const [key, , original] = f.execute.mock.calls[0];
    // Every attempt of that intention used the same key and parameters.
    for (const call of f.execute.mock.calls) expect([call[0], call[2]]).toEqual([key, original]);
    f.execute
      .mockReset()
      .mockResolvedValueOnce(moved(2, product('p', 1)))
      .mockResolvedValueOnce(moved(3, product('p', 2)));
    await restored.refresh();
    await vi.waitFor(() => expect(f.data.size).toBe(0));
    expect(before).toBeGreaterThanOrEqual(2);
    const [replay, next] = f.execute.mock.calls;
    expect([replay[0], replay[2]]).toEqual([key, original]);
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(next[0]).not.toBe(replay[0]);
    expect(next[2].payload).toEqual({ deltas: [{ product_id: 'p', delta: 1 }] });
    expect(restored.getSnapshot().snapshot?.products[0].quantity).toBe(2);
  });
  it('gives up intentions older than 7 days without sending them', async () => {
    const f = setup();
    const old: PendingIntent = {
      version: 2,
      id: 'old',
      createdAt: Date.now() - INTENT_MAX_AGE_MS - 1000,
      steps: [{ id: 'old', command }],
      index: 0,
      sent: true,
      label: 'Fait',
    };
    f.journal.setItem(`${PENDING_PREFIX}u:r:old`, JSON.stringify(old));
    const store = new SharedPantryStore(f.backend, 'u', 'r', f.journal, () => true);
    await store.refresh();
    await settle();
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.data.size).toBe(0);
    expect(store.getSnapshot().error).toContain('7 jours');
    expect(store.writable).toBe(true);
  });
  it('abandons an expired request without replaying it or marking a row refused', async () => {
    const f = setup(12000, snapshot(1, [product('p', 0)]));
    await f.store.refresh();
    f.execute.mockRejectedValueOnce(new BackendError('Interrompu', 'uncertain'));
    expect(await f.store.mutate([command], 'Fait')).toBe(false);
    f.execute.mockRejectedValueOnce(
      new BackendError(
        'Demande trop ancienne pour être vérifiée. Actualisez la réserve avant de recommencer.',
        'rejected',
        '22023',
        'request_expired',
      ),
    );
    expect(await f.store.resume()).toBe(false);
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(f.store.getSnapshot().queue).toEqual([]);
    expect(f.store.getSnapshot().refused).toEqual({});
    expect(f.store.getSnapshot().error).toContain('trop ancienne');
    expect(f.data.size).toBe(0);
  });
  it('applies the receipt of revision N+1 and reads the snapshot after a gap', async () => {
    const f = setup(12000, snapshot(1, [product('p', 0)]));
    await f.store.refresh();
    f.execute.mockResolvedValueOnce(moved(2, product('p', 1)));
    expect(await f.store.mutate([command], 'Fait')).toBe(true);
    expect(f.getSnapshot).toHaveBeenCalledOnce();
    expect(f.store.getSnapshot().snapshot?.products[0].quantity).toBe(1);
    // Another phone wrote revision 3: this receipt (4) does not follow 2.
    f.execute.mockResolvedValueOnce(moved(4, product('p', 3)));
    f.getSnapshot.mockResolvedValueOnce(snapshot(4, [product('p', 3)]));
    expect(await f.store.mutate([command], 'Fait')).toBe(true);
    expect(f.getSnapshot).toHaveBeenCalledTimes(2);
    expect(f.store.getSnapshot().snapshot?.reserve.revision).toBe(4);
  });
  it('polls the revision alone and downloads the snapshot only when it moved', async () => {
    const f = setup();
    await f.store.refresh();
    await f.store.poll();
    await f.store.poll();
    expect(f.getRevision).toHaveBeenCalledTimes(2);
    expect(f.getSnapshot).toHaveBeenCalledOnce();
    f.getRevision.mockResolvedValue(2);
    f.getSnapshot.mockResolvedValue(snapshot(2));
    await f.store.poll();
    expect(f.getSnapshot).toHaveBeenCalledTimes(2);
    expect(f.store.getSnapshot().snapshot?.reserve.revision).toBe(2);
    // A lost answer right after a good one does not lock the app.
    f.getRevision.mockRejectedValueOnce(new Error('network'));
    await f.store.poll();
    expect(f.store.getSnapshot().status).toBe('ready');
    expect(f.store.writable).toBe(true);
  });
  it('rereads when the revision says the account lost access', async () => {
    const f = setup();
    await f.store.refresh();
    f.getRevision.mockResolvedValue(null);
    f.getSnapshot.mockResolvedValue(null);
    await f.store.poll();
    expect(f.store.getSnapshot().snapshot).toBeNull();
    expect(f.store.writable).toBe(false);
  });
  it('does not send a tap whose journal entry cannot be written', async () => {
    const f = setup(12000, snapshot(1, [product('p', 0)]));
    await f.store.refresh();
    f.journal.setItem = () => {
      throw new Error('quota');
    };
    expect(f.store.changeStock({ id: 'p' }, 1)).toBe(false);
    expect(f.store.getSnapshot().queue).toEqual([]);
    expect(f.execute).not.toHaveBeenCalled();
  });
  it('flushes grouped taps without waiting for the window', async () => {
    const f = setup(12000, snapshot(1, [product('p', 0)]));
    await f.store.refresh();
    f.execute.mockResolvedValue(moved(2, product('p', 2)));
    f.store.changeStock({ id: 'p' }, 1);
    f.store.changeStock({ id: 'p' }, 1);
    const started = Date.now();
    expect(await f.store.flush()).toBe(true);
    expect(Date.now() - started).toBeLessThan(BATCH_QUIET_MS);
    expect(f.store.getSnapshot().snapshot?.products[0].quantity).toBe(2);
    f.execute.mockRejectedValueOnce(new BackendError('Interrompu', 'uncertain'));
    f.store.changeStock({ id: 'p' }, 1);
    expect(await f.store.flush()).toBe(false);
    expect(f.store.getSnapshot().uncertain).not.toBeNull();
  });
  it('reports a refusal to its caller only after the confirmed state was read again', async () => {
    const f = setup(12000, snapshot(1, [product('p', 1)]));
    await f.store.refresh();
    f.execute.mockRejectedValueOnce(refusal('stock_insufficient'));
    f.getSnapshot.mockResolvedValue(snapshot(2, [product('p', 0)]));
    expect(await f.store.mutate([command], 'Fait')).toBe(false);
    expect(f.store.getSnapshot().snapshot?.products[0].quantity).toBe(0);
    expect(f.store.getSnapshot().error).toBe('stock_insufficient');
  });
  it('restarts a queue stopped by a short loss of network at the next poll', async () => {
    vi.useFakeTimers();
    const f = setup(12000, snapshot(1, [product('p', 0)]));
    await f.store.refresh();
    f.execute.mockResolvedValue(moved(2, product('p', 1)));
    f.store.changeStock({ id: 'p' }, 1);
    f.disconnect();
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.execute).not.toHaveBeenCalled();
    f.reconnect();
    await f.store.poll(); // Same revision: the queue alone must restart.
    await settle();
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.store.getSnapshot().queue).toEqual([]);
  });
  it('resolves flush when grouped taps cancel each other before sending', async () => {
    const f = setup(12000, snapshot(1, [product('p', 1)]));
    await f.store.refresh();
    // A read in flight holds the pump: the batch is still open when flush starts waiting.
    let release!: (value: ReserveSnapshot) => void;
    f.getSnapshot.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const reading = f.store.refresh();
    f.store.changeStock({ id: 'p' }, 1);
    const flushed = f.store.flush();
    f.store.changeStock({ id: 'p' }, -1);
    release(snapshot(1, [product('p', 1)]));
    await reading;
    expect(await flushed).toBe(true);
    expect(f.execute).not.toHaveBeenCalled();
  });
  it('says a chain was partly saved when the journal fails after a confirmed step', async () => {
    const f = setup(12000, snapshot(1));
    await f.store.refresh();
    const setItem = f.journal.setItem;
    let writes = 0;
    f.journal.setItem = (key, value) => {
      if (++writes > 2) throw new Error('quota');
      setItem(key, value);
    };
    f.getSnapshot.mockResolvedValue(snapshot(2, [product('p', 0)]));
    const create = { action: 'create_product', payload: { id: 'p', name: 'p' } } as const;
    expect(await f.store.mutate([create, command], 'Produit enregistré.')).toBe(false);
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.store.getSnapshot().error).toContain('enregistrée en partie');
  });
});
describe('one journal shared by two tabs of the same account', () => {
  /** A server keyed like mutate_reserve: a replay returns the historical receipt. */
  function server() {
    let quantity = 0;
    let revision = 1;
    const receipts = new Map<string, { params: string; receipt: MutationReceipt }>();
    const execute = vi.fn<ReserveBackend['execute']>(async (id, _reserve, command) => {
      const params = JSON.stringify(command);
      const known = receipts.get(id);
      if (known) {
        if (known.params !== params)
          throw new BackendError('reused', 'rejected', '22023', 'idempotency_key_reused');
        return known.receipt;
      }
      if (command.action !== 'stock_batch') throw new Error('unexpected');
      quantity += command.payload.deltas.reduce((sum, d) => sum + d.delta, 0);
      const receipt = moved(++revision, product('p', quantity));
      receipts.set(id, { params, receipt });
      return receipt;
    });
    const backend = {
      execute,
      getSnapshot: async () => snapshot(revision, [product('p', quantity)]),
      getRevision: async () => revision,
    } as unknown as ReserveBackend;
    return { backend, execute, quantity: () => quantity };
  }
  it('never cancels or extends a batch that the other tab already sent', async () => {
    const journal = storage();
    const s = server();
    const a = new SharedPantryStore(s.backend, 'u', 'r', journal, () => true);
    await a.refresh();
    expect(a.changeStock({ id: 'p' }, 1)).toBe(true);
    // The other tab opens, adopts the unsent batch and sends it at once.
    const b = new SharedPantryStore(s.backend, 'u', 'r', journal, () => true);
    await b.refresh();
    await vi.waitFor(() => expect(s.quantity()).toBe(1));
    // A's next taps start a new batch instead of rewriting the sent one.
    expect(a.changeStock({ id: 'p' }, -1)).toBe(true);
    expect(a.changeStock({ id: 'p' }, 1)).toBe(true);
    expect(a.changeStock({ id: 'p' }, 1)).toBe(true);
    expect(await a.flush()).toBe(true);
    await vi.waitFor(() => expect(journal.data.size).toBe(0));
    expect(s.quantity()).toBe(2);
    expect(a.getSnapshot().error).toBe('');
    expect(a.getSnapshot().snapshot?.products[0].quantity).toBe(2);
    const keys = s.execute.mock.calls.map((call) => call[0]);
    expect(new Set(keys).size).toBe(2);
  });
});
describe('submit: final outcomes for screens that show their own result', () => {
  it('resolves with the receipt, quietly: no global notice', async () => {
    const f = setup();
    await f.store.refresh();
    f.execute.mockResolvedValueOnce({ ...moved(2, product('p', 1)), scan_id: 's', processed: 1 });
    const submitted = f.store.submitScan('p', 1)!;
    expect(submitted.id).toBeTruthy();
    const outcome = await submitted.settled;
    expect(outcome).toMatchObject({ status: 'done', receipt: { scan_id: 's', processed: 1 } });
    expect(f.store.getSnapshot().notice).toBe('');
    expect(f.store.getSnapshot().snapshot?.reserve.revision).toBe(2);
  });
  it('waits through a lost answer: the replay with the same key gives the final outcome', async () => {
    const f = setup(20);
    await f.store.refresh();
    f.execute.mockImplementationOnce(() => new Promise(() => {}));
    const submitted = f.store.submitScan('p', 1)!;
    let outcome: unknown = null;
    void submitted.settled.then((value) => (outcome = value));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(f.store.getSnapshot().uncertain?.id).toBe(submitted.id);
    expect(outcome).toBeNull();
    // Nothing new is accepted while the first scan is to check.
    expect(f.store.submitScan('p', 1)).toBeNull();
    f.execute.mockResolvedValueOnce({ ...moved(2, product('p', 1)), scan_id: submitted.id });
    await f.store.resume();
    await settle();
    expect(outcome).toMatchObject({ status: 'done', receipt: { scan_id: submitted.id } });
    const keys = f.execute.mock.calls.map((call) => call[0]);
    expect(keys).toEqual([submitted.id, submitted.id]);
  });
  it('a refusal is final and reported with its code, without a global error', async () => {
    const f = setup();
    await f.store.refresh();
    f.execute.mockRejectedValueOnce(refusal('stock_insufficient'));
    const outcome = await f.store.submitScan('p', -1)!.settled;
    expect(outcome).toMatchObject({ status: 'refused', reason: 'stock_insufficient' });
    expect(f.store.getSnapshot().error).toBe('');
    expect(f.store.getSnapshot().queue).toEqual([]);
  });
  it('is refused before anything is queued when the reserve cannot be written', async () => {
    const f = setup();
    expect(f.store.submitScan('p', 1)).toBeNull();
    expect(f.execute).not.toHaveBeenCalled();
  });
  it('the creation of an unknown code is a pending scan until its receipt', async () => {
    const f = setup();
    await f.store.refresh();
    let answer!: (receipt: MutationReceipt) => void;
    f.execute.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const submitted = f.store.submitIncomplete({ id: 'n', barcode: '3760123450010', quantity: 1 })!;
    await settle();
    expect(f.store.getSnapshot().scanPending).toBe(true);
    expect(f.store.getSnapshot().rows.n).toBe(true);
    expect(f.store.getSnapshot().snapshot?.products).toEqual([]);
    answer({ ...moved(2, { ...product('n', 1), incomplete_since: 'x' }), product_id: 'n' });
    expect(await submitted.settled).toMatchObject({ status: 'done' });
    expect(f.store.getSnapshot().snapshot?.products[0]).toMatchObject({ id: 'n', quantity: 1 });
  });
});
describe('products to complete in the domain model', () => {
  it('maps a nameless incomplete product and keeps it exportable and cacheable', async () => {
    const { snapshotState } = await import('./store');
    const { backupSnapshot } = await import('../storage');
    const row = {
      ...product('00000000-0000-4000-8000-000000000001', 0),
      name: null,
      barcode: '3270190008217',
      incomplete_since: 'x',
      updated_at: '2026-11-26T12:00:00.000Z',
    };
    const state = snapshotState(snapshot(1, [row]), 'name');
    expect(state.products[0]).toMatchObject({ name: '', incompleteSince: 'x' });
    expect(backupSnapshot(snapshot(1, [row])).products[0].name).toBe('3270190008217');
  });
});
describe('phase 4: put away, direct quantities, thresholds', () => {
  const plan = {
    entries: [{ product_id: 'p', quantity: 3 }],
    items: ['line'],
    marks: [],
    unchecked_items: [],
    unchecked_marks: ['q'],
  };
  it('puts away in one quiet request: pending beside the stock until the receipt', async () => {
    const f = setup(12000, snapshot(1, [product('p', 1)]));
    await f.store.refresh();
    let answer!: (receipt: MutationReceipt) => void;
    f.execute.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const submitted = f.store.submitPutAway(plan)!;
    await settle();
    const view = f.store.getSnapshot();
    // Nothing is shown as done: the confirmed stock is unchanged, the 3 wait beside it.
    expect(view.snapshot?.products[0].quantity).toBe(1);
    expect(view.stock.p).toEqual({ delta: 3, uncertain: false });
    expect(view.rows).toMatchObject({ line: true, 'auto:q': true });
    expect(f.execute).toHaveBeenCalledTimes(1);
    // Empty lists are not sent.
    expect(f.execute.mock.calls[0][2]).toEqual({
      action: 'put_away',
      payload: { entries: plan.entries, items: ['line'], unchecked_marks: ['q'] },
    });
    answer(moved(2, product('p', 4)));
    expect(await submitted.settled).toMatchObject({ status: 'done' });
    expect(f.store.getSnapshot().snapshot?.products[0].quantity).toBe(4);
    expect(f.store.getSnapshot().stock).toEqual({});
    expect(f.store.getSnapshot().notice).toBe('');
  });
  it('a lost answer stays to check and is replayed with the same key, never doubled', async () => {
    const f = setup(20, snapshot(1, [product('p', 1)]));
    await f.store.refresh();
    f.execute.mockImplementationOnce(() => new Promise(() => {}));
    const submitted = f.store.submitPutAway(plan)!;
    let outcome: unknown = null;
    void submitted.settled.then((value) => (outcome = value));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(f.store.getSnapshot().uncertain?.id).toBe(submitted.id);
    expect(f.store.getSnapshot().stock.p).toEqual({ delta: 3, uncertain: true });
    expect(outcome).toBeNull();
    expect(f.store.submitPutAway(plan)).toBeNull();
    f.execute.mockResolvedValueOnce(moved(2, product('p', 4)));
    await f.store.resume();
    await settle();
    expect(outcome).toMatchObject({ status: 'done' });
    expect(f.execute.mock.calls.map((call) => call[0])).toEqual([submitted.id, submitted.id]);
  });
  it('a refusal is final: nothing written, the stock is read again', async () => {
    const f = setup(12000, snapshot(1, [product('p', 1)]));
    await f.store.refresh();
    f.execute.mockRejectedValueOnce(
      new BackendError('shopping_not_found', 'rejected', 'P0002', 'shopping_not_found'),
    );
    const outcome = await f.store.submitPutAway(plan)!.settled;
    expect(outcome).toMatchObject({ status: 'refused', reason: 'shopping_not_found' });
    expect(f.store.getSnapshot().stock).toEqual({});
    expect(f.getSnapshot).toHaveBeenCalledTimes(2);
  });
  it('« fixer à N » joins the ± batch as a delta from confirmed plus pending', async () => {
    vi.useFakeTimers();
    const f = setup(12000, snapshot(1, [product('p', 3)]));
    await f.store.refresh();
    expect(f.store.changeStock({ id: 'p' }, 1)).toBe(true);
    expect(f.store.setStock({ id: 'p' }, 10)).toBe(true);
    expect(f.store.getSnapshot().stock.p.delta).toBe(7);
    expect(f.store.getSnapshot().snapshot?.products[0].quantity).toBe(3);
    expect(f.store.setStock({ id: 'p' }, 10)).toBe(true);
    expect(f.store.setStock({ id: 'p' }, -1)).toBe(false);
    expect(f.store.setStock({ id: 'p' }, 2.5)).toBe(false);
    f.execute.mockResolvedValueOnce(moved(2, product('p', 10)));
    await vi.advanceTimersByTimeAsync(1300);
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.execute.mock.calls[0][2]).toEqual({
      action: 'stock_batch',
      payload: { deltas: [{ product_id: 'p', delta: 7 }] },
    });
    expect(f.store.getSnapshot().snapshot?.products[0].quantity).toBe(10);
  });
  it('fixing back to the confirmed value cancels the pending taps', async () => {
    vi.useFakeTimers();
    const f = setup(12000, snapshot(1, [product('p', 3)]));
    await f.store.refresh();
    f.store.changeStock({ id: 'p' }, 1);
    f.store.changeStock({ id: 'p' }, 1);
    expect(f.store.setStock({ id: 'p' }, 3)).toBe(true);
    expect(f.store.getSnapshot().stock).toEqual({});
    await vi.advanceTimersByTimeAsync(1300);
    expect(f.execute).not.toHaveBeenCalled();
  });
  it('thresholds from the sheet are quiet and mark the product row until the receipt', async () => {
    const f = setup(12000, snapshot(1, [product('p', 3)]));
    await f.store.refresh();
    let answer!: (receipt: MutationReceipt) => void;
    f.execute.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const submitted = f.store.submitThresholds('p', null, 6)!;
    await settle();
    expect(f.store.getSnapshot().rows.p).toBe(true);
    // Without a threshold, no target is sent.
    expect(f.execute.mock.calls[0][2]).toEqual({
      action: 'update_product',
      payload: { product_id: 'p', minimum: null, target: null },
    });
    answer(moved(2, product('p', 3)));
    expect(await submitted.settled).toMatchObject({ status: 'done' });
    expect(f.store.getSnapshot().rows).toEqual({});
  });
});
describe('phase 4 review: « Fixer à N » when the other phone wrote meanwhile', () => {
  it('says so when the confirmed quantity after the receipt is not N', async () => {
    vi.useFakeTimers();
    const f = setup(12000, snapshot(1, [product('p', 3)]));
    await f.store.refresh();
    expect(f.store.setStock({ id: 'p' }, 5)).toBe(true);
    // The server had 1 (the other phone took 2): +2 gives 3, not 5.
    f.execute.mockResolvedValueOnce(moved(2, product('p', 3)));
    await vi.advanceTimersByTimeAsync(1300);
    expect(f.store.getSnapshot().error).toContain('Fixer à N');
  });
  it('stays silent when N is reached, and a later tap cancels the check', async () => {
    vi.useFakeTimers();
    const f = setup(12000, snapshot(1, [product('p', 3)]));
    await f.store.refresh();
    f.store.setStock({ id: 'p' }, 5);
    f.execute.mockResolvedValueOnce(moved(2, product('p', 5)));
    await vi.advanceTimersByTimeAsync(1300);
    expect(f.store.getSnapshot().error).toBe('');
    f.store.setStock({ id: 'p' }, 7);
    f.store.changeStock({ id: 'p' }, 1);
    f.execute.mockResolvedValueOnce(moved(3, product('p', 8)));
    await vi.advanceTimersByTimeAsync(1300);
    expect(f.store.getSnapshot().error).toBe('');
  });
});
