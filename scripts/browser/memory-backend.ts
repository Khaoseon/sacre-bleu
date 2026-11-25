// In-memory ReserveBackend for browser fixtures. It mirrors the business rules of
// public.mutate_reserve (see supabase/migrations) closely enough for UI tests; the
// real database stays the authority and is covered by pgTAP and the API suites.
// Never initializes a Supabase client and never makes a network request.
import { SharedPantryStore, snapshotState } from '../../src/backend/store';
import type {
  MutationReceipt,
  ReserveBackend,
  ReserveCommand,
  ReserveSnapshot,
} from '../../src/backend/contracts';
import { BackendError } from '../../src/backend/errors';
import type { State } from '../../src/model';

type Product = ReserveSnapshot['products'][number];
type Item = ReserveSnapshot['shopping'][number];
type Baseline = { id: string; quantity: number; checked: boolean }[];
interface ScanRecord {
  id: string;
  productId: string;
  mode: 1 | -1;
  quantity: number;
  version: number;
  cancelled: boolean;
  lastRevision: number;
  lastStockVersion: number;
  before: Baseline;
  after: string;
}
export type Failure = 'none' | 'rejected' | 'uncertain';

const RESERVE = 'reserve';
const now = () => new Date().toISOString();
const refusal = (code: string, message: string) => Object.assign(new Error(message), { code });

export function snapshotFromState(state: State, stamp = '2026-10-30T12:00:00Z'): ReserveSnapshot {
  return {
    reserve: {
      id: RESERVE,
      name: 'Réserve de test',
      revision: 1,
      owner_id: 'tester',
      created_at: stamp,
      updated_at: stamp,
    },
    members: [{ reserve_id: RESERVE, user_id: 'tester', role: 'owner', joined_at: stamp }],
    categories: state.categories.map((c) => ({
      id: c.id,
      reserve_id: RESERVE,
      key: c.key,
      name: c.name,
      icon: c.icon,
      sort_order: c.sortOrder,
      updated_at: stamp,
    })),
    products: state.products.map((p) => ({
      id: p.id,
      reserve_id: RESERVE,
      name: p.name,
      barcode: p.barcode ?? null,
      brand: p.brand ?? null,
      size: p.size ?? null,
      unit: p.unit ?? null,
      category_id: p.category?.id ?? null,
      photo_path: null,
      photo_version: 0,
      off_barcode: p.external?.barcode ?? null,
      off_image_url: p.external?.imageUrl ?? null,
      stock_version: 1,
      quantity: p.quantity,
      minimum: p.minimum ?? null,
      updated_at: stamp,
    })),
    shopping: state.shopping.map((i) => ({
      id: i.id,
      reserve_id: RESERVE,
      product_id: i.productId ?? null,
      category_id: i.category?.id ?? null,
      name: i.name,
      quantity: i.quantity,
      checked: i.checked,
      version: 1,
      created_at: stamp,
      updated_at: stamp,
    })),
  };
}

export function memoryReserve(initial: State) {
  let snapshot = snapshotFromState(initial);
  let online = true;
  let failure: Failure = 'none';
  let gate: (() => void) | null = null;
  const receipts = new Map<string, MutationReceipt>();
  const scans = new Map<string, ScanRecord>();

  const product = (id: string) => {
    const found = snapshot.products.find((p) => p.id === id);
    if (!found) throw refusal('P0002', 'Produit introuvable dans cette réserve.');
    return found;
  };
  const baseline = (productId: string): Baseline =>
    snapshot.shopping
      .filter((i) => i.product_id === productId)
      .map((i) => ({ id: i.id, quantity: i.quantity, checked: i.checked }));
  const applyScanShopping = (before: Baseline, total: number) => {
    let remaining = total;
    for (const entry of before) {
      if (entry.checked) continue;
      const quantity = Math.max(0, entry.quantity - remaining);
      remaining = Math.max(0, remaining - entry.quantity);
      const item = snapshot.shopping.find((i) => i.id === entry.id);
      if (item && (item.quantity !== quantity || item.checked !== (quantity === 0)))
        Object.assign(item, { quantity, checked: quantity === 0, version: item.version + 1 });
    }
  };
  const moveStock = (p: Product, delta: number) => {
    const quantity = p.quantity + delta;
    if (quantity < 0 || quantity > 9999)
      throw refusal('23514', 'Quantité ou capacité de la réserve dépassée.');
    Object.assign(p, { quantity, stock_version: p.stock_version + 1, updated_at: now() });
  };
  const fields = [
    'name',
    'barcode',
    'brand',
    'size',
    'unit',
    'category_id',
    'photo_path',
    'off_barcode',
    'off_image_url',
  ] as const;

  function apply(requestId: string, command: ReserveCommand): Omit<MutationReceipt, 'revision'> {
    const revision = snapshot.reserve.revision;
    const name = (command.payload as { name?: string }).name;
    if (name !== undefined && (name.trim().length < 1 || name.trim().length > 120))
      throw refusal('23514', 'Quantité ou capacité de la réserve dépassée.');
    switch (command.action) {
      case 'create_product': {
        const id = command.payload.id ?? crypto.randomUUID();
        const barcode = command.payload.barcode?.trim() || null;
        if (barcode && snapshot.products.some((p) => p.barcode === barcode))
          throw refusal('23505', 'Ce code-barres est déjà utilisé dans votre réserve.');
        const stamp = now();
        const quantity = command.payload.initial_quantity ?? 0;
        snapshot.products.push({
          id,
          reserve_id: RESERVE,
          name: command.payload.name.trim(),
          barcode,
          brand: command.payload.brand?.trim() || null,
          size: command.payload.size ?? null,
          unit: command.payload.unit ?? null,
          category_id: command.payload.category_id ?? null,
          photo_path: command.payload.photo_path ?? null,
          photo_version: 0,
          off_barcode: command.payload.off_barcode ?? null,
          off_image_url: command.payload.off_image_url ?? null,
          stock_version: 1,
          quantity,
          minimum: command.payload.minimum ?? null,
          updated_at: stamp,
        });
        return { product_id: id, stock: quantity };
      }
      case 'update_product': {
        const p = product(command.payload.product_id);
        for (const key of fields)
          if (key in command.payload) Object.assign(p, { [key]: command.payload[key] ?? null });
        if ('minimum' in command.payload) p.minimum = command.payload.minimum ?? null;
        p.updated_at = now();
        return { product_id: p.id };
      }
      case 'delete_product': {
        const p = product(command.payload.product_id);
        for (const item of snapshot.shopping)
          if (item.product_id === p.id)
            Object.assign(item, { product_id: null, version: item.version + 1 });
        snapshot.products = snapshot.products.filter((x) => x.id !== p.id);
        return { product_id: p.id, deleted: true };
      }
      case 'add_shopping': {
        const { product_id: link, quantity } = command.payload;
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 9999)
          throw refusal('22023', 'Quantité de courses invalide.');
        const linked = link ? product(link) : null;
        const existing =
          linked && snapshot.shopping.find((i) => i.product_id === link && !i.checked);
        if (existing) {
          Object.assign(existing, {
            quantity: existing.quantity + quantity,
            version: existing.version + 1,
          });
          return { shopping_id: existing.id };
        }
        const id = command.payload.id ?? crypto.randomUUID();
        const stamp = now();
        snapshot.shopping.push({
          id,
          reserve_id: RESERVE,
          product_id: link ?? null,
          category_id: linked ? null : (command.payload.category_id ?? null),
          name: linked ? linked.name : (command.payload.name ?? '').trim(),
          quantity,
          checked: false,
          version: 1,
          created_at: stamp,
          updated_at: stamp,
        } satisfies Item);
        return { shopping_id: id };
      }
      case 'update_shopping': {
        const { shopping_id, ...patch } = command.payload;
        const item = snapshot.shopping.find((i) => i.id === shopping_id);
        if (!item) throw refusal('P0002', 'Article introuvable dans cette réserve.');
        let quantity = 'quantity' in patch ? patch.quantity! : item.quantity;
        const checked =
          'checked' in patch ? patch.checked! : 'quantity' in patch ? false : item.checked;
        if (!checked && quantity === 0 && !('quantity' in patch)) quantity = 1;
        Object.assign(item, {
          name: 'name' in patch ? patch.name!.trim() : item.name,
          quantity,
          checked,
          version: item.version + 1,
        });
        return { shopping_id };
      }
      case 'delete_shopping': {
        const before = snapshot.shopping.length;
        snapshot.shopping = snapshot.shopping.filter((i) => i.id !== command.payload.shopping_id);
        if (snapshot.shopping.length === before)
          throw refusal('P0002', 'Article introuvable dans cette réserve.');
        return { shopping_id: command.payload.shopping_id, deleted: true };
      }
      case 'stock':
      case 'scan': {
        const { delta } = command.payload;
        if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 9999)
          throw refusal('22023', 'Mouvement de stock invalide.');
        const p = product(command.payload.product_id);
        const before = baseline(p.id);
        moveStock(p, delta);
        if (command.action === 'stock')
          return { product_id: p.id, stock: p.quantity, stock_version: p.stock_version };
        if (delta > 0) applyScanShopping(before, delta);
        scans.set(requestId, {
          id: requestId,
          productId: p.id,
          mode: delta > 0 ? 1 : -1,
          quantity: Math.abs(delta),
          version: 1,
          cancelled: false,
          lastRevision: revision + 1,
          lastStockVersion: p.stock_version,
          before,
          after: JSON.stringify(baseline(p.id)),
        });
        return {
          scan_id: requestId,
          scan_version: 1,
          processed: Math.abs(delta),
          product_id: p.id,
          stock: p.quantity,
          stock_version: p.stock_version,
        };
      }
      case 'adjust_scan':
      case 'undo_scan': {
        const scan = scans.get(command.payload.scan_id);
        if (!scan) throw refusal('42501', 'Ce scan ne vous appartient pas.');
        const p = snapshot.products.find((x) => x.id === scan.productId);
        if (
          scan.cancelled ||
          scan.version !== command.payload.expected_version ||
          scan.lastRevision !== revision ||
          !p ||
          p.stock_version !== scan.lastStockVersion ||
          JSON.stringify(baseline(p.id)) !== scan.after
        )
          throw refusal(
            '40001',
            'Scan périmé : une autre modification empêche sa correction ou son annulation.',
          );
        const total = command.action === 'undo_scan' ? 0 : command.payload.quantity;
        if (
          command.action === 'adjust_scan' &&
          (!Number.isInteger(total) || total < 1 || total > 9999)
        )
          throw refusal('22023', 'Le total traité doit être compris entre 1 et 9999.');
        if (total === scan.quantity)
          throw Object.assign(new Error('unchanged'), { unchanged: scan });
        moveStock(p, scan.mode * (total - scan.quantity));
        if (scan.mode === 1) applyScanShopping(scan.before, total);
        Object.assign(scan, {
          quantity: total,
          version: scan.version + 1,
          cancelled: command.action === 'undo_scan',
          lastRevision: revision + 1,
          lastStockVersion: p.stock_version,
          after: JSON.stringify(baseline(p.id)),
        });
        return {
          scan_id: scan.id,
          scan_version: scan.version,
          processed: total,
          product_id: p.id,
          stock: p.quantity,
          stock_version: p.stock_version,
          cancelled: scan.cancelled,
        };
      }
      default:
        throw refusal('22023', 'Action non autorisée.');
    }
  }

  const backend = {
    createReserve: async () => {
      throw Error('Outside fixture scope');
    },
    getSnapshot: async () => {
      if (!online) throw new BackendError('Hors ligne.', 'unavailable');
      return structuredClone(snapshot);
    },
    execute: async (requestId, _reserve, command) => {
      if (gate)
        await new Promise<void>((resolve) => {
          gate = resolve;
        });
      if (failure !== 'none')
        throw new BackendError('La réserve a changé. Actualisez avant de réessayer.', failure);
      const cached = receipts.get(requestId);
      if (cached) return cached;
      // Transactional: a refused command leaves the snapshot untouched.
      const previous = structuredClone(snapshot);
      const previousScans = structuredClone([...scans]);
      let receipt: MutationReceipt;
      try {
        const result = apply(requestId, command);
        snapshot.reserve = { ...snapshot.reserve, revision: snapshot.reserve.revision + 1 };
        receipt = { ...result, revision: snapshot.reserve.revision };
      } catch (error) {
        snapshot = previous;
        scans.clear();
        for (const [k, v] of previousScans) scans.set(k, v);
        const unchanged = (error as { unchanged?: ScanRecord }).unchanged;
        if (!unchanged) throw error;
        const p = product(unchanged.productId);
        receipt = {
          scan_id: unchanged.id,
          scan_version: unchanged.version,
          processed: unchanged.quantity,
          product_id: p.id,
          stock: p.quantity,
          revision: snapshot.reserve.revision,
        };
      }
      receipts.set(requestId, receipt);
      return receipt;
    },
  } satisfies ReserveBackend;

  const store = new SharedPantryStore(backend, 'tester', RESERVE, sessionStorage, () => online);
  const controls = {
    store,
    /** Next mutations fail with this kind until reset to 'none'. */
    fail: (kind: Failure) => {
      failure = kind;
    },
    online: async (connected: boolean) => {
      online = connected;
      await store.refresh();
    },
    /** Holds every following mutation until finish() is called. */
    hold: () => {
      gate = () => {};
    },
    finish: () => {
      const release = gate;
      gate = null;
      release?.();
    },
    snapshot: () => structuredClone(snapshot),
    /** Server state in the client's domain shape, for assertions. */
    state: (): State => snapshotState(structuredClone(snapshot), 'name'),
  };
  return controls;
}
export type FixtureControls = ReturnType<typeof memoryReserve>;
declare global {
  interface Window {
    fixture: FixtureControls;
  }
}
