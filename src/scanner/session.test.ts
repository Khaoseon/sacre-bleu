import { describe, expect, it, vi } from 'vitest';
import { memoryBackend, snapshotFromState } from '../../scripts/browser/memory-backend';
import { SharedPantryStore } from '../backend/store';
import { BackendError } from '../backend/errors';
import type { ReserveBackend } from '../backend/contracts';
import { defaultCategories, type State } from '../model';
import type { LookupResult, ProductProvider } from '../productInfo';
import { GROUP_WINDOW_MS, ScanSession, type Feedback } from './session';

const PENNE = '8076802085738';
const THON = '3263670011111';
const UNKNOWN = '3760123450010';
function state(): State {
  const categories = defaultCategories();
  return {
    version: 1,
    revision: 1,
    sort: 'name',
    categories,
    products: [
      { id: 'penne', name: 'Penne', barcode: PENNE, quantity: 3, updatedAt: '' },
      { id: 'thon', name: 'Thon', barcode: THON, quantity: 1, updatedAt: '' },
    ],
    shopping: [],
  };
}
function journal() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size;
    },
  };
}
const tick = async (n = 30) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
async function setup(options: { provider?: ProductProvider } = {}) {
  const rules = memoryBackend(snapshotFromState(state()));
  let hold: Promise<void> | null = null;
  let release = () => {};
  let lose = 0;
  const calls: { action: string; payload: unknown }[] = [];
  const backend: ReserveBackend = {
    createReserve: async () => ({ reserve_id: 'reserve', revision: 1 }),
    getSnapshot: async () => rules.snapshot(),
    getRevision: async () => rules.revision(),
    execute: async (id, _reserve, command) => {
      calls.push({ action: command.action, payload: command.payload });
      if (hold) await hold;
      const receipt = rules.execute(id, command);
      if (lose > 0) {
        lose--;
        throw new BackendError('lost', 'uncertain');
      }
      return receipt;
    },
  };
  const store = new SharedPantryStore(backend, 'u', 'reserve', journal(), () => true, 12000);
  await store.refresh();
  const feedback: Feedback[] = [];
  let now = 1000;
  const session = new ScanSession({
    store,
    provider: options.provider,
    now: () => now,
    feedback: (kind) => feedback.push(kind),
    storage: journal(),
  });
  const stock = (id: string) => rules.snapshot().products.find((p) => p.id === id)?.quantity;
  return {
    rules,
    store,
    session,
    feedback,
    calls,
    stock,
    advance: (ms: number) => (now += ms),
    hold: () => {
      hold = new Promise((resolve) => (release = () => resolve()));
    },
    release: () => {
      hold = null;
      release();
    },
    loseNext: () => (lose = 1),
  };
}

describe('scan session', () => {
  it('five different codes in a row are five confirmed movements', async () => {
    const f = await setup();
    const codes = ['4000000000001', '4000000000002', '4000000000003', '4000000000004'];
    for (const [i, code] of codes.entries())
      f.rules.execute(crypto.randomUUID(), {
        action: 'create_product',
        payload: { id: `p${i}`, name: `P${i}`, barcode: code },
      });
    await f.store.refresh();
    for (const code of [PENNE, ...codes]) {
      f.session.present(code);
      f.advance(400);
    }
    await tick();
    expect(f.calls.filter((c) => c.action === 'scan')).toHaveLength(5);
    expect(f.stock('penne')).toBe(4);
    expect(codes.map((_, i) => f.stock(`p${i}`))).toEqual([1, 1, 1, 1]);
    expect(f.session.getSnapshot().count).toBe(5);
    expect(f.session.getSnapshot().groups.every((g) => g.phase === 'confirmed')).toBe(true);
  });
  it('the same product presented again is one group ×N, corrected absolutely', async () => {
    const f = await setup();
    f.session.present(PENNE);
    await tick();
    f.advance(1500);
    f.session.present(PENNE);
    await tick();
    const group = f.session.getSnapshot().current!;
    expect(group).toMatchObject({ wanted: 2, confirmed: 2, phase: 'confirmed', stock: 5 });
    expect(f.calls.map((c) => c.action)).toEqual(['scan', 'adjust_scan']);
    expect(f.calls[1].payload).toMatchObject({ quantity: 2 });
    expect(f.stock('penne')).toBe(5);
  });
  it('presentations during a request become one correction, never shown as confirmed early', async () => {
    const f = await setup();
    f.hold();
    f.session.present(PENNE);
    await tick();
    f.session.present(PENNE);
    f.session.present(PENNE);
    expect(f.session.getSnapshot().current).toMatchObject({
      phase: 'sending',
      wanted: 3,
      confirmed: 0,
    });
    expect(f.session.getSnapshot().current?.stock).toBe(3);
    f.release();
    await tick();
    expect(f.calls.map((c) => c.action)).toEqual(['scan', 'adjust_scan']);
    expect(f.session.getSnapshot().current).toMatchObject({ confirmed: 3, phase: 'confirmed' });
    expect(f.stock('penne')).toBe(6);
  });
  it('undo cancels the whole group in the database', async () => {
    const f = await setup();
    f.session.present(PENNE);
    await tick();
    f.session.present(PENNE);
    await tick();
    expect(f.stock('penne')).toBe(5);
    f.session.undo();
    expect(f.session.getSnapshot().current?.phase).toBe('undoing');
    await tick();
    expect(f.stock('penne')).toBe(3);
    expect(f.session.getSnapshot().current).toMatchObject({ phase: 'undone', stock: 3 });
    expect(f.session.getSnapshot().count).toBe(0);
  });
  it('undo waits: refused while a request of the group is in flight', async () => {
    const f = await setup();
    f.hold();
    f.session.present(PENNE);
    await tick();
    f.session.undo();
    expect(f.calls.map((c) => c.action)).toEqual(['scan']);
    f.release();
    await tick();
    expect(f.session.getSnapshot().current?.phase).toBe('confirmed');
  });
  it('a correction refused because the reserve moved becomes a new scan: nothing is lost', async () => {
    const f = await setup();
    f.session.present(PENNE);
    await tick();
    // The other phone writes meanwhile.
    f.rules.execute(crypto.randomUUID(), {
      action: 'stock',
      payload: { product_id: 'thon', delta: 1 },
    });
    f.session.present(PENNE);
    await tick();
    expect(f.calls.map((c) => c.action)).toEqual(['scan', 'adjust_scan', 'scan']);
    expect(f.stock('penne')).toBe(5);
    const [latest, first] = f.session.getSnapshot().groups;
    expect(first).toMatchObject({ confirmed: 1, closed: true });
    expect(latest).toMatchObject({ confirmed: 1, phase: 'confirmed' });
    expect(f.session.getSnapshot().count).toBe(2);
  });
  it('remove mode: refused at zero without a request, capped at the stock', async () => {
    const f = await setup();
    f.session.setMode(-1);
    f.session.present(THON);
    await tick();
    expect(f.stock('thon')).toBe(0);
    f.session.present(THON);
    await tick();
    expect(f.session.getSnapshot().current).toMatchObject({ wanted: 1, limited: true });
    expect(f.calls.map((c) => c.action)).toEqual(['scan']);
    f.advance(GROUP_WINDOW_MS + 1);
    f.session.present(THON);
    expect(f.session.getSnapshot().current).toMatchObject({
      phase: 'refused',
      reason: 'stock_insufficient',
    });
    expect(f.calls).toHaveLength(1);
    expect(f.feedback.at(-1)).toBe('refused');
  });
  it('a lost answer is shown as uncertain, then confirmed once replayed with the same key', async () => {
    const f = await setup();
    f.loseNext();
    f.session.present(PENNE);
    await tick();
    expect(f.session.getSnapshot().current?.phase).toBe('uncertain');
    expect(f.stock('penne')).toBe(4);
    // A new presentation is not counted while a request is to check.
    f.advance(GROUP_WINDOW_MS + 1);
    f.session.present(THON);
    expect(f.session.getSnapshot().current).toMatchObject({
      phase: 'refused',
      reason: 'uncertain_pending',
    });
    await f.store.resume();
    await tick();
    const penne = f.session.getSnapshot().groups.find((g) => g.productId === 'penne')!;
    expect(penne).toMatchObject({ phase: 'confirmed', confirmed: 1, stock: 4 });
    expect(f.stock('penne')).toBe(4);
    expect(f.calls.filter((c) => c.action === 'scan')).toHaveLength(2);
  });
  it('an unknown code enters « À compléter » named by Open Food Facts; the session goes on', async () => {
    const provider: ProductProvider = {
      lookup: vi.fn(async (): Promise<LookupResult> => ({
        status: 'found',
        product: {
          name: 'Galettes de riz',
          categoryKey: 'sucre',
          external: { provider: 'open-food-facts', barcode: UNKNOWN },
        },
      })),
    };
    const f = await setup({ provider });
    f.session.present(UNKNOWN);
    expect(f.session.getSnapshot().current?.phase).toBe('lookup');
    f.advance(300);
    f.session.present(PENNE);
    await tick();
    const product = f.rules.snapshot().products.find((p) => p.barcode === UNKNOWN)!;
    expect(product).toMatchObject({ name: 'Galettes de riz', quantity: 1 });
    expect(product.incomplete_since).toBeTruthy();
    expect(product.category_id).toBe(
      f.rules.snapshot().categories.find((c) => c.key === 'sucre')!.id,
    );
    expect(f.stock('penne')).toBe(4);
    expect(f.feedback).toEqual(['unknown', 'add']);
  });
  it('an unknown code presented twice is ×2; undoing it removes the product', async () => {
    const f = await setup();
    f.session.present(UNKNOWN);
    f.session.present(UNKNOWN);
    await tick();
    expect(f.rules.snapshot().products.find((p) => p.barcode === UNKNOWN)?.quantity).toBe(2);
    expect(f.session.getSnapshot().current).toMatchObject({ wanted: 2, created: true });
    f.session.undo();
    await tick();
    expect(f.rules.snapshot().products.some((p) => p.barcode === UNKNOWN)).toBe(false);
  });
  it('remove mode: an unknown code is ignored, then set aside with a stock of 0 on request', async () => {
    const f = await setup();
    f.session.setMode(-1);
    f.session.present(UNKNOWN);
    await tick();
    expect(f.session.getSnapshot().current?.phase).toBe('ignored');
    expect(f.calls).toEqual([]);
    f.session.setAside();
    await tick();
    const product = f.rules.snapshot().products.find((p) => p.barcode === UNKNOWN)!;
    expect(product).toMatchObject({ quantity: 0, name: null });
    expect(f.session.getSnapshot().count).toBe(0);
  });
  it('×N chooser sets the absolute total', async () => {
    const f = await setup();
    f.session.present(PENNE);
    await tick();
    f.session.setTotal(6);
    await tick();
    expect(f.stock('penne')).toBe(9);
    f.session.setTotal(2);
    await tick();
    expect(f.stock('penne')).toBe(5);
    expect(f.session.getSnapshot().current).toMatchObject({ wanted: 2, confirmed: 2 });
  });
  it('survives an unmount and remount of its screen (StrictMode)', async () => {
    const f = await setup();
    f.session.dispose();
    f.session.attach();
    f.session.present(PENNE);
    await tick();
    expect(f.stock('penne')).toBe(4);
  });
  it('presentations during an undo without answer start a new group, never vanish', async () => {
    const f = await setup();
    f.session.present(PENNE);
    await tick();
    f.loseNext();
    f.session.undo();
    await tick();
    expect(f.session.getSnapshot().current?.phase).toBe('undoing');
    f.session.present(PENNE);
    expect(f.session.getSnapshot().current).toMatchObject({
      phase: 'refused',
      reason: 'uncertain_pending',
      wanted: 0,
    });
    await f.store.resume();
    await tick();
    const undone = f.session.getSnapshot().groups.find((g) => g.phase === 'undone');
    expect(undone).toMatchObject({ wanted: 0, stock: 3 });
    expect(f.stock('penne')).toBe(3);
    expect(f.session.getSnapshot().count).toBe(0);
  });
  it('a lowered total refused because the reserve moved is said, not dropped', async () => {
    const f = await setup();
    f.session.present(PENNE);
    await tick();
    f.session.setTotal(3);
    await tick();
    f.rules.execute(crypto.randomUUID(), {
      action: 'stock',
      payload: { product_id: 'thon', delta: 1 },
    });
    f.session.setTotal(1);
    await tick();
    expect(f.session.getSnapshot().current).toMatchObject({
      wanted: 3,
      confirmed: 3,
      closed: true,
      reason: 'scan_stale',
    });
    expect(f.stock('penne')).toBe(6);
  });
  it('the mode is remembered on the device and splits groups', async () => {
    const f = await setup();
    f.session.present(PENNE);
    await tick();
    f.session.setMode(-1);
    expect(f.session.getSnapshot().current).toBeNull();
    f.session.present(PENNE);
    await tick();
    expect(f.calls.map((c) => [c.action, (c.payload as { delta?: number }).delta])).toEqual([
      ['scan', 1],
      ['scan', -1],
    ]);
    expect(f.stock('penne')).toBe(3);
  });
});
