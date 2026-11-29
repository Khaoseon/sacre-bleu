// In-memory ReserveBackend for browser fixtures and contract tests. It mirrors the rules of
// public.mutate_reserve and its private.act_* functions (supabase/migrations): same actions,
// same refusal codes, same receipts with changed rows. The shared contract scenarios
// (scripts/backend/contract.scenarios.ts) run against both this backend and the local stack,
// so a divergence fails a test. Never initializes a Supabase client or makes a request.
import { clearPrivateIntents, SharedPantryStore, snapshotState } from '../../src/backend/store';
import type {
  CategoryRow,
  MarkRow,
  MutationReceipt,
  ReserveBackend,
  ReserveCommand,
  ReserveSnapshot,
} from '../../src/backend/contracts';
import { BackendError } from '../../src/backend/errors';
import type { State } from '../../src/model';

type Product = ReserveSnapshot['products'][number];
type Item = ReserveSnapshot['shopping'][number];
interface ScanRecord {
  id: string;
  productId: string;
  mode: 1 | -1;
  quantity: number;
  version: number;
  cancelled: boolean;
  lastRevision: number;
  lastStockVersion: number;
  /** create_incomplete: undoing this scan removes the product. */
  createdProduct?: boolean;
}
interface Touched {
  members?: boolean;
  products?: string[];
  shopping?: string[];
  categories?: string[];
  removed_products?: string[];
  removed_shopping?: string[];
  removed_categories?: string[];
}
type Result = { response: Record<string, unknown>; touched: Touched; unchanged?: boolean };
export type Failure = 'none' | 'rejected' | 'uncertain';

const RESERVE = 'reserve';
const MAX = 9999;
const now = () => new Date().toISOString();
/** Same shape as a PostgREST refusal: SQLSTATE class and stable code as message. */
const refusal = (code: string, reason: string) => Object.assign(new Error(reason), { code });
const conflict = (reason: string) => refusal('40001', reason);
const int = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
const keys = (payload: object, allowed: string[]) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    throw refusal('22023', 'invalid_payload');
  if (Object.keys(payload).some((k) => !allowed.includes(k)))
    throw refusal('22023', 'invalid_payload');
};
const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= max;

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
      name: p.incompleteSince && !p.name ? null : p.name,
      incomplete_since: p.incompleteSince ?? null,
      barcode: p.barcode ?? null,
      brand: p.brand ?? null,
      size: p.size ?? null,
      unit: p.unit ?? null,
      category_id: p.category?.id ?? null,
      photo_path: null,
      photo_version: 0,
      off_barcode: p.external?.barcode ?? null,
      off_image_url: p.external?.imageUrl ?? null,
      barcodes: [...(p.barcodes ?? [])],
      stock_version: 1,
      quantity: p.quantity,
      minimum: p.minimum ?? null,
      target: p.target ?? null,
      updated_at: stamp,
    })),
    marks: (state.marks ?? []).map((m) => ({
      product_id: m.productId,
      reserve_id: RESERVE,
      checked: m.checked,
      dismissed: m.dismissed,
      quantity_offset: m.offset,
      version: 1,
      updated_at: stamp,
    })),
    // Automatic lines are computed, never stored.
    shopping: state.shopping
      .filter((i) => !i.automatic)
      .map((i) => ({
        id: i.id,
        reserve_id: RESERVE,
        product_id: i.productId ?? null,
        category_id: i.category?.id ?? null,
        name: i.name,
        quantity: i.quantity,
        checked: i.checked,
        created_by: i.createdBy ?? null,
        version: 1,
        created_at: stamp,
        updated_at: stamp,
      })),
  };
}

/** The reserve rules over one snapshot. Exported for the contract tests. */
export function memoryBackend(initial: ReserveSnapshot, actor = 'tester') {
  let snapshot = structuredClone(initial);
  const receipts = new Map<string, { params: string; receipt: MutationReceipt }>();
  // Receipts purged after 30 days leave a tombstone: replaying their key is refused.
  const tombstones = new Set<string>();
  let scans = new Map<string, ScanRecord>();

  const product = (id: unknown) => {
    const found = snapshot.products.find((p) => p.id === id);
    if (!found) throw refusal('P0002', 'product_not_found');
    return found;
  };
  const category = (id: unknown) => {
    if (id === null || id === undefined) return null;
    const found = snapshot.categories.find((c) => c.id === id);
    if (!found) throw refusal('P0002', 'category_not_found');
    return found.id;
  };
  const inAlert = (p: Product) => p.minimum !== null && p.quantity < p.minimum;
  const autoQuantity = (p: Product) => (inAlert(p) ? (p.target ?? p.minimum!) - p.quantity : 0);
  const mark = (productId: string) => snapshot.marks.find((m) => m.product_id === productId);
  const settle = (p: Product) => {
    if (!inAlert(p)) snapshot.marks = snapshot.marks.filter((m) => m.product_id !== p.id);
  };
  const thresholds = (minimum: number | null, target: number | null) => {
    if (minimum !== null && (minimum < 0 || minimum > MAX)) throw refusal('23514', 'invalid_field');
    if (target !== null && (target < 1 || target > MAX || minimum === null || target < minimum))
      throw refusal('23514', 'invalid_field');
  };
  const moveStock = (p: Product, delta: number) => {
    if (p.quantity + delta < 0) throw refusal('23514', 'stock_insufficient');
    if (p.quantity + delta > MAX) throw refusal('23514', 'stock_limit');
    Object.assign(p, { quantity: p.quantity + delta, stock_version: p.stock_version + 1 });
    p.updated_at = now();
    settle(p);
  };
  const entries = (value: unknown, field: 'delta' | 'quantity', positive: boolean) => {
    if (!Array.isArray(value) || value.length > 200) throw refusal('22023', 'invalid_payload');
    const seen = new Set<string>();
    return value.map((entry) => {
      keys(entry, ['product_id', field]);
      const id = (entry as Record<string, unknown>).product_id;
      const delta = int((entry as Record<string, unknown>)[field]);
      if (typeof id !== 'string' || seen.has(id)) throw refusal('22023', 'invalid_payload');
      if (delta === null || delta === 0 || Math.abs(delta) > MAX || (positive && delta < 0))
        throw refusal('22023', 'invalid_quantity');
      seen.add(id);
      return { id, delta };
    });
  };
  const productFields = (p: Partial<Product>, payload: Record<string, unknown>) => {
    if ('name' in payload) {
      // null is a missing name, allowed only while incomplete (checked by named()).
      if (payload.name === null) p.name = null;
      else if (!text(payload.name, 120)) throw refusal('23514', 'invalid_field');
      else p.name = (payload.name as string).trim();
    }
    if ('barcode' in payload) {
      const barcode = (payload.barcode as string | null)?.trim() || null;
      if (barcode !== null && !/^[0-9]{4,32}$/.test(barcode))
        throw refusal('23514', 'invalid_field');
      const owner = barcode ? codeOwner(barcode) : undefined;
      if (owner && owner.id !== p.id) throw refusal('23505', 'barcode_taken');
      // One of its own extra codes becomes the main code (guard_main_barcode).
      if (barcode) p.barcodes = (p.barcodes ?? []).filter((code) => code !== barcode);
      p.barcode = barcode;
    }
    if ('brand' in payload) p.brand = (payload.brand as string | null)?.trim() || null;
    if ('size' in payload) p.size = (payload.size as number | null) ?? null;
    if ('unit' in payload) p.unit = (payload.unit as Product['unit']) ?? null;
    if ((p.size === null) !== (p.unit === null)) throw refusal('23514', 'invalid_field');
    if ('category_id' in payload) p.category_id = category(payload.category_id);
    if ('off_barcode' in payload) p.off_barcode = (payload.off_barcode as string | null) ?? null;
    if ('off_image_url' in payload)
      p.off_image_url = (payload.off_image_url as string | null) ?? null;
  };
  /** The product holding a code, as main or extra code (one code, one product). */
  const codeOwner = (code: string) =>
    snapshot.products.find((x) => x.barcode === code || (x.barcodes ?? []).includes(code));
  const addExtra = (p: Product, code: string) => {
    if (codeOwner(code)) throw refusal('23505', 'barcode_taken');
    if ((p.barcodes ?? []).length >= 19) throw refusal('23514', 'barcode_limit');
    p.barcodes = [...(p.barcodes ?? []), code];
  };
  /** products_named_unless_incomplete */
  const named = (p: Partial<Product>) => {
    if (p.name === null && !(p.incomplete_since && p.barcode))
      throw refusal('23514', 'invalid_field');
  };
  const detach = (productId: string) => {
    const detached = snapshot.shopping.filter((i) => i.product_id === productId);
    for (const item of detached)
      Object.assign(item, { product_id: null, version: item.version + 1, updated_at: now() });
    return detached.map((i) => i.id);
  };
  const remove = (productId: string) => {
    const detached = detach(productId);
    snapshot.products = snapshot.products.filter((x) => x.id !== productId);
    snapshot.marks = snapshot.marks.filter((m) => m.product_id !== productId);
    return detached;
  };
  const blank = (id: string, incomplete: boolean): Product => ({
    id,
    reserve_id: RESERVE,
    name: null,
    incomplete_since: incomplete ? now() : null,
    barcode: null,
    brand: null,
    size: null,
    unit: null,
    category_id: null,
    photo_path: null,
    photo_version: 0,
    off_barcode: null,
    off_image_url: null,
    barcodes: [],
    stock_version: 1,
    quantity: 0,
    minimum: null,
    target: null,
    updated_at: now(),
  });
  const allCategories = () =>
    [...snapshot.categories].sort((a, b) => a.sort_order - b.sort_order).map((c) => c.id);
  const renumber = () =>
    [...snapshot.categories]
      .sort((a, b) => a.sort_order - b.sort_order)
      .forEach((c, index) => (c.sort_order = index));

  function apply(requestId: string, command: ReserveCommand): Result {
    const payload = command.payload as Record<string, unknown>;
    const revision = snapshot.reserve.revision;
    switch (command.action) {
      case 'create_product': {
        keys(payload, [
          'id',
          'name',
          'barcode',
          'brand',
          'size',
          'unit',
          'category_id',
          'off_barcode',
          'off_image_url',
          'initial_quantity',
          'minimum',
          'target',
        ]);
        const id = (payload.id as string) ?? crypto.randomUUID();
        if (snapshot.products.some((p) => p.id === id)) throw refusal('23505', 'already_exists');
        const quantity = payload.initial_quantity === undefined ? 0 : int(payload.initial_quantity);
        if (quantity === null || quantity < 0 || quantity > MAX)
          throw refusal('23514', 'invalid_field');
        const minimum = (payload.minimum as number | null | undefined) ?? null;
        const target = (payload.target as number | null | undefined) ?? null;
        thresholds(minimum, target);
        const p: Product = { ...blank(id, false), quantity, minimum, target };
        productFields(p, { ...payload, name: payload.name ?? '' });
        named(p);
        snapshot.products.push(p);
        return { response: { product_id: id, stock: quantity }, touched: { products: [id] } };
      }
      case 'update_product': {
        keys(payload, [
          'product_id',
          'name',
          'barcode',
          'brand',
          'size',
          'unit',
          'category_id',
          'off_barcode',
          'off_image_url',
          'minimum',
          'target',
        ]);
        const p = product(payload.product_id);
        const next = structuredClone(p);
        productFields(next, payload);
        named(next);
        if ('minimum' in payload || 'target' in payload) {
          next.minimum =
            'minimum' in payload ? ((payload.minimum as number | null) ?? null) : p.minimum;
          next.target =
            'target' in payload
              ? ((payload.target as number | null) ?? null)
              : 'minimum' in payload && payload.minimum === null
                ? null
                : p.target;
          thresholds(next.minimum, next.target);
          next.stock_version++;
        }
        next.updated_at = now();
        Object.assign(p, next);
        settle(p);
        return { response: { product_id: p.id }, touched: { products: [p.id] } };
      }
      case 'delete_product': {
        keys(payload, ['product_id']);
        const p = product(payload.product_id);
        const detached = remove(p.id);
        return {
          response: { product_id: p.id, deleted: true },
          touched: { removed_products: [p.id], shopping: detached },
        };
      }
      case 'create_incomplete': {
        keys(payload, [
          'id',
          'barcode',
          'name',
          'brand',
          'size',
          'unit',
          'category_id',
          'off_barcode',
          'off_image_url',
          'quantity',
        ]);
        const id = (payload.id as string) ?? crypto.randomUUID();
        const quantity = payload.quantity === undefined ? 0 : int(payload.quantity);
        if (quantity === null || quantity < 0 || quantity > MAX)
          throw refusal('22023', 'invalid_quantity');
        if (typeof payload.barcode !== 'string' || !payload.barcode.trim())
          throw refusal('22023', 'invalid_payload');
        if (snapshot.products.some((p) => p.id === id)) throw refusal('23505', 'already_exists');
        const p = blank(id, true);
        const { quantity: _quantity, ...fields } = payload;
        const name = typeof fields.name === 'string' && fields.name.trim() ? fields.name : null;
        productFields(p, { ...fields, name });
        named(p);
        snapshot.products.push(p);
        if (!quantity)
          return { response: { product_id: id, stock: 0 }, touched: { products: [id] } };
        moveStock(p, quantity);
        scans.set(requestId, {
          id: requestId,
          productId: id,
          mode: 1,
          quantity,
          version: 1,
          cancelled: false,
          lastRevision: revision + 1,
          lastStockVersion: p.stock_version,
          createdProduct: true,
        });
        return {
          response: {
            product_id: id,
            scan_id: requestId,
            scan_version: 1,
            processed: quantity,
            stock: p.quantity,
            stock_version: p.stock_version,
          },
          touched: { products: [id] },
        };
      }
      case 'complete_product': {
        keys(payload, ['product_id', 'name', 'category_id', 'minimum', 'target']);
        const p = product(payload.product_id);
        const name =
          'name' in payload
            ? typeof payload.name === 'string' && payload.name.trim()
              ? payload.name.trim()
              : null
            : p.name;
        if (!name) throw refusal('23514', 'name_required');
        if (name.length > 120) throw refusal('23514', 'invalid_field');
        const next = structuredClone(p);
        next.name = name;
        if ('category_id' in payload) next.category_id = category(payload.category_id);
        if ('minimum' in payload || 'target' in payload) {
          next.minimum =
            'minimum' in payload ? ((payload.minimum as number | null) ?? null) : p.minimum;
          next.target =
            'target' in payload
              ? ((payload.target as number | null) ?? null)
              : 'minimum' in payload && payload.minimum === null
                ? null
                : p.target;
          thresholds(next.minimum, next.target);
          next.stock_version++;
        }
        next.incomplete_since = null;
        next.updated_at = now();
        Object.assign(p, next);
        settle(p);
        return { response: { product_id: p.id }, touched: { products: [p.id] } };
      }
      case 'merge_product': {
        keys(payload, ['product_id', 'into_id']);
        if (payload.product_id === payload.into_id) throw refusal('22023', 'invalid_payload');
        const source = product(payload.product_id);
        if (!source.incomplete_since) throw refusal('22023', 'product_complete');
        const target = product(payload.into_id);
        const codes = [source.barcode, ...(source.barcodes ?? [])].filter(
          (code): code is string => !!code,
        );
        const detached = remove(source.id);
        // The chosen product keeps its code and gains the codes of the incomplete one.
        for (const code of codes)
          if (!target.barcode) target.barcode = code;
          else addExtra(target, code);
        if (target.off_barcode === null) {
          target.off_barcode = source.off_barcode;
          target.off_image_url = source.off_image_url;
        }
        target.updated_at = now();
        if (source.quantity > 0) moveStock(target, source.quantity);
        return {
          response: {
            product_id: target.id,
            merged: source.id,
            stock: target.quantity,
            stock_version: target.stock_version,
          },
          touched: { products: [target.id], removed_products: [source.id], shopping: detached },
        };
      }
      case 'add_shopping': {
        keys(payload, ['id', 'product_id', 'name', 'quantity', 'category_id']);
        const quantity = int(payload.quantity);
        if (quantity === null || quantity < 1 || quantity > MAX)
          throw refusal('22023', 'invalid_quantity');
        const link = (payload.product_id as string | null | undefined) ?? null;
        if (link) {
          if (payload.category_id != null) throw refusal('22023', 'invalid_payload');
          const p = product(link);
          if (inAlert(p) && !snapshot.shopping.some((i) => i.product_id === link)) {
            const m = mark(link);
            if (!m)
              snapshot.marks.push({
                product_id: link,
                reserve_id: RESERVE,
                checked: false,
                dismissed: false,
                quantity_offset: Math.min(MAX, quantity),
                version: 1,
                updated_at: now(),
              });
            else
              Object.assign(m, {
                quantity_offset: m.dismissed
                  ? quantity - autoQuantity(p)
                  : Math.min(MAX, m.quantity_offset + quantity),
                checked: false,
                dismissed: false,
                version: m.version + 1,
                updated_at: now(),
              });
            return { response: { product_id: link }, touched: { products: [link] } };
          }
          const existing = snapshot.shopping.find((i) => i.product_id === link && !i.checked);
          if (existing) {
            if (existing.quantity + quantity > MAX) throw refusal('23514', 'invalid_field');
            Object.assign(existing, {
              quantity: existing.quantity + quantity,
              version: existing.version + 1,
              updated_at: now(),
            });
            return { response: { shopping_id: existing.id }, touched: { shopping: [existing.id] } };
          }
        } else if (!text(payload.name, 120)) throw refusal('23514', 'invalid_field');
        const id = (payload.id as string) ?? crypto.randomUUID();
        const stamp = now();
        // A manual linked line is the product's only line: no automatic state survives it.
        if (link) snapshot.marks = snapshot.marks.filter((m) => m.product_id !== link);
        snapshot.shopping.push({
          id,
          reserve_id: RESERVE,
          product_id: link,
          category_id: link ? null : category(payload.category_id),
          name: link
            ? (product(link).name ?? product(link).barcode!)
            : (payload.name as string).trim(),
          quantity,
          checked: false,
          created_by: actor,
          version: 1,
          created_at: stamp,
          updated_at: stamp,
        } satisfies Item);
        return { response: { shopping_id: id }, touched: { shopping: [id] } };
      }
      case 'update_shopping': {
        keys(payload, ['shopping_id', 'name', 'quantity', 'checked', 'category_id']);
        const item = snapshot.shopping.find((i) => i.id === payload.shopping_id);
        if (!item) throw refusal('P0002', 'shopping_not_found');
        let quantity = 'quantity' in payload ? int(payload.quantity) : item.quantity;
        const checked =
          'checked' in payload
            ? payload.checked === true
            : 'quantity' in payload
              ? false
              : item.checked;
        if (!checked && quantity === 0 && !('quantity' in payload)) quantity = 1;
        if (quantity === null || quantity < 0 || quantity > MAX || (!checked && quantity === 0))
          throw refusal('23514', 'invalid_field');
        if ('name' in payload && !text(payload.name, 120)) throw refusal('23514', 'invalid_field');
        const categoryId =
          'category_id' in payload ? category(payload.category_id) : item.category_id;
        if (item.product_id && categoryId) throw refusal('23514', 'invalid_field');
        if (
          !checked &&
          item.product_id &&
          snapshot.shopping.some(
            (i) => i.id !== item.id && i.product_id === item.product_id && !i.checked,
          )
        )
          throw refusal('23505', 'already_exists');
        Object.assign(item, {
          name: 'name' in payload ? (payload.name as string).trim() : item.name,
          category_id: categoryId,
          quantity,
          checked,
          version: item.version + 1,
          updated_at: now(),
        });
        return { response: { shopping_id: item.id }, touched: { shopping: [item.id] } };
      }
      case 'delete_shopping': {
        keys(payload, ['shopping_id']);
        const before = snapshot.shopping.length;
        snapshot.shopping = snapshot.shopping.filter((i) => i.id !== payload.shopping_id);
        if (snapshot.shopping.length === before) throw refusal('P0002', 'shopping_not_found');
        return {
          response: { shopping_id: payload.shopping_id, deleted: true },
          touched: { removed_shopping: [payload.shopping_id as string] },
        };
      }
      case 'mark_shopping': {
        keys(payload, ['product_id', 'checked', 'dismissed', 'quantity']);
        const p = product(payload.product_id);
        if (!inAlert(p)) throw conflict('not_in_alert');
        if (snapshot.shopping.some((i) => i.product_id === p.id)) throw conflict('manual_line');
        const m = mark(p.id);
        let checked = (payload.checked as boolean | undefined) ?? m?.checked ?? false;
        let dismissed = (payload.dismissed as boolean | undefined) ?? m?.dismissed ?? false;
        if (payload.dismissed === true) checked = false;
        if (payload.checked === true) dismissed = false;
        let offset = m?.quantity_offset ?? 0;
        if ('quantity' in payload) {
          const quantity = int(payload.quantity);
          if (quantity === null || quantity < 1 || quantity > MAX)
            throw refusal('22023', 'invalid_quantity');
          offset = quantity - autoQuantity(p);
        }
        snapshot.marks = snapshot.marks.filter((x) => x.product_id !== p.id);
        if (checked || dismissed || offset !== 0)
          snapshot.marks.push({
            product_id: p.id,
            reserve_id: RESERVE,
            checked,
            dismissed,
            quantity_offset: offset,
            version: (m?.version ?? 0) + 1,
            updated_at: now(),
          });
        return { response: { product_id: p.id }, touched: { products: [p.id] } };
      }
      case 'clear_checked': {
        keys(payload, []);
        const items = snapshot.shopping.filter((i) => i.checked).map((i) => i.id);
        const marks = snapshot.marks.filter((m) => m.checked).map((m) => m.product_id);
        snapshot.shopping = snapshot.shopping.filter((i) => !i.checked);
        snapshot.marks = snapshot.marks.filter((m) => !m.checked);
        return {
          response: { cleared: items.length + marks.length },
          touched: { removed_shopping: items, products: marks },
        };
      }
      case 'stock':
      case 'scan': {
        keys(payload, ['product_id', 'delta']);
        const delta = int(payload.delta);
        if (delta === null || delta === 0 || Math.abs(delta) > MAX)
          throw refusal('22023', 'invalid_quantity');
        const p = product(payload.product_id);
        moveStock(p, delta);
        const stock = { product_id: p.id, stock: p.quantity, stock_version: p.stock_version };
        if (command.action === 'stock') return { response: stock, touched: { products: [p.id] } };
        scans.set(requestId, {
          id: requestId,
          productId: p.id,
          mode: delta > 0 ? 1 : -1,
          quantity: Math.abs(delta),
          version: 1,
          cancelled: false,
          lastRevision: revision + 1,
          lastStockVersion: p.stock_version,
        });
        return {
          response: { scan_id: requestId, scan_version: 1, processed: Math.abs(delta), ...stock },
          touched: { products: [p.id] },
        };
      }
      case 'adjust_scan':
      case 'undo_scan': {
        keys(
          payload,
          command.action === 'undo_scan'
            ? ['scan_id', 'expected_version']
            : ['scan_id', 'expected_version', 'quantity'],
        );
        const scan = scans.get(payload.scan_id as string);
        if (!scan) throw refusal('42501', 'scan_forbidden');
        if (
          scan.cancelled ||
          scan.version !== payload.expected_version ||
          scan.lastRevision !== revision
        )
          throw conflict('scan_stale');
        const p = snapshot.products.find((x) => x.id === scan.productId);
        if (!p || p.stock_version !== scan.lastStockVersion) throw conflict('scan_stale');
        const total = command.action === 'undo_scan' ? 0 : int(payload.quantity);
        if (total === null || (command.action === 'adjust_scan' && (total < 1 || total > MAX)))
          throw refusal('22023', 'invalid_quantity');
        if (command.action === 'undo_scan' && scan.createdProduct && p.incomplete_since) {
          // The scan created this product and nothing changed since: the undo removes it.
          Object.assign(scan, {
            quantity: 0,
            version: scan.version + 1,
            cancelled: true,
            lastRevision: revision + 1,
          });
          const detached = remove(p.id);
          return {
            response: {
              scan_id: scan.id,
              scan_version: scan.version,
              processed: 0,
              product_id: p.id,
              stock: 0,
              cancelled: true,
              deleted: true,
            },
            touched: { removed_products: [p.id], shopping: detached },
          };
        }
        if (total === scan.quantity)
          return {
            unchanged: true,
            response: {
              scan_id: scan.id,
              scan_version: scan.version,
              processed: total,
              product_id: p.id,
              stock: p.quantity,
            },
            touched: { products: [p.id] },
          };
        moveStock(p, scan.mode * (total - scan.quantity));
        Object.assign(scan, {
          quantity: total,
          version: scan.version + 1,
          cancelled: command.action === 'undo_scan',
          lastRevision: revision + 1,
          lastStockVersion: p.stock_version,
        });
        return {
          response: {
            scan_id: scan.id,
            scan_version: scan.version,
            processed: total,
            product_id: p.id,
            stock: p.quantity,
            stock_version: p.stock_version,
            cancelled: scan.cancelled,
          },
          touched: { products: [p.id] },
        };
      }
      case 'stock_batch': {
        keys(payload, ['deltas']);
        if (!Array.isArray(payload.deltas) || !payload.deltas.length)
          throw refusal('22023', 'invalid_payload');
        const moves = entries(payload.deltas, 'delta', false).sort((a, b) =>
          a.id.localeCompare(b.id),
        );
        for (const move of moves) moveStock(product(move.id), move.delta);
        return { response: { moved: moves.length }, touched: { products: moves.map((m) => m.id) } };
      }
      case 'put_away': {
        keys(payload, ['entries', 'items', 'marks', 'unchecked_items', 'unchecked_marks']);
        const list = (field: string) => {
          const value = payload[field] ?? [];
          if (!Array.isArray(value) || value.length > 200)
            throw refusal('22023', 'invalid_payload');
          return [...new Set(value as string[])];
        };
        const itemIds = list('items');
        const markIds = list('marks');
        const keepItems = list('unchecked_items');
        const keepMarks = list('unchecked_marks');
        if (
          itemIds.some((id) => keepItems.includes(id)) ||
          markIds.some((id) => keepMarks.includes(id))
        )
          throw refusal('22023', 'invalid_payload');
        if (keepItems.some((id) => !snapshot.shopping.some((i) => i.id === id)))
          throw refusal('P0002', 'shopping_not_found');
        // Fence: what is put away is still on the list and still checked.
        if (
          itemIds.some((id) => !snapshot.shopping.some((i) => i.id === id && i.checked)) ||
          markIds.some((id) => !snapshot.marks.some((m) => m.product_id === id && m.checked))
        )
          throw conflict('list_changed');
        const moves = entries(payload.entries ?? [], 'quantity', true).sort((a, b) =>
          a.id.localeCompare(b.id),
        );
        for (const move of moves) moveStock(product(move.id), move.delta);
        snapshot.shopping = snapshot.shopping.filter((i) => !itemIds.includes(i.id));
        snapshot.marks = snapshot.marks.filter((m) => !markIds.includes(m.product_id));
        // « Pas trouvé »: the line stays, unchecked; an empty mark is not kept.
        for (const item of snapshot.shopping)
          if (keepItems.includes(item.id) && item.checked)
            Object.assign(item, { checked: false, version: item.version + 1, updated_at: now() });
        for (const m of snapshot.marks)
          if (keepMarks.includes(m.product_id) && m.checked)
            Object.assign(m, { checked: false, version: m.version + 1, updated_at: now() });
        snapshot.marks = snapshot.marks.filter(
          (m) =>
            !keepMarks.includes(m.product_id) ||
            m.checked ||
            m.dismissed ||
            m.quantity_offset !== 0,
        );
        return {
          response: { stored: moves.length },
          touched: {
            products: [...moves.map((m) => m.id), ...markIds, ...keepMarks],
            shopping: keepItems,
            removed_shopping: itemIds,
          },
        };
      }
      case 'set_member_name': {
        keys(payload, ['name']);
        if (!('name' in payload) || !(payload.name === null || typeof payload.name === 'string'))
          throw refusal('22023', 'invalid_payload');
        const name = (payload.name as string | null)?.trim() || null;
        if (name && name.length > 40) throw refusal('23514', 'invalid_field');
        const member = snapshot.members.find((m) => m.user_id === actor);
        if (!member) throw refusal('42501', 'reserve_forbidden');
        member.display_name = name;
        return { response: { user_id: actor }, touched: { members: true } };
      }
      case 'add_barcode': {
        keys(payload, ['product_id', 'barcode']);
        const code = typeof payload.barcode === 'string' ? payload.barcode.trim() : '';
        if (!/^[0-9]{4,32}$/.test(code)) throw refusal('22023', 'invalid_barcode');
        const p = product(payload.product_id);
        if (!p.barcode) {
          if (codeOwner(code)) throw refusal('23505', 'barcode_taken');
          p.barcode = code;
        } else addExtra(p, code);
        p.updated_at = now();
        return { response: { product_id: p.id }, touched: { products: [p.id] } };
      }
      case 'remove_barcode': {
        keys(payload, ['product_id', 'barcode']);
        const p = product(payload.product_id);
        const extras = p.barcodes ?? [];
        if (p.barcode === payload.barcode) {
          const [next, ...rest] = extras;
          if (p.incomplete_since && !next) throw refusal('23514', 'invalid_field');
          p.barcode = next ?? null;
          p.barcodes = rest;
        } else {
          if (!extras.includes(payload.barcode as string))
            throw refusal('P0002', 'barcode_not_found');
          p.barcodes = extras.filter((code) => code !== payload.barcode);
        }
        p.updated_at = now();
        return { response: { product_id: p.id }, touched: { products: [p.id] } };
      }
      case 'create_category': {
        keys(payload, ['id', 'name', 'icon']);
        if (snapshot.categories.length >= 60) throw refusal('23514', 'category_limit');
        if (!text(payload.name, 40)) throw refusal('23514', 'invalid_field');
        const name = (payload.name as string).trim();
        if (snapshot.categories.some((c) => c.name?.toLowerCase() === name.toLowerCase()))
          throw refusal('23505', 'category_name_taken');
        const icon = (payload.icon as string | undefined) ?? 'package';
        if (!/^[a-z][a-z0-9-]{0,39}$/.test(icon)) throw refusal('23514', 'invalid_field');
        const id = (payload.id as string) ?? crypto.randomUUID();
        snapshot.categories.push({
          id,
          reserve_id: RESERVE,
          key: null,
          name,
          icon,
          sort_order: snapshot.categories.length,
          updated_at: now(),
        } satisfies CategoryRow);
        return { response: { category_id: id }, touched: { categories: [id] } };
      }
      case 'update_category': {
        keys(payload, ['category_id', 'name', 'icon']);
        const c = snapshot.categories.find((x) => x.id === payload.category_id);
        if (!c) throw refusal('P0002', 'category_not_found');
        const name =
          'name' in payload ? (payload.name === null ? null : String(payload.name).trim()) : c.name;
        if ((name !== null && !text(name, 40)) || (name === null && c.key === null))
          throw refusal('23514', 'invalid_field');
        if (
          name !== null &&
          snapshot.categories.some(
            (x) => x.id !== c.id && x.name?.toLowerCase() === name.toLowerCase(),
          )
        )
          throw refusal('23505', 'category_name_taken');
        const icon = 'icon' in payload ? String(payload.icon) : c.icon;
        if (!/^[a-z][a-z0-9-]{0,39}$/.test(icon)) throw refusal('23514', 'invalid_field');
        Object.assign(c, { name, icon, updated_at: now() });
        return { response: { category_id: c.id }, touched: { categories: [c.id] } };
      }
      case 'reorder_categories': {
        keys(payload, ['order']);
        const order = payload.order;
        if (!Array.isArray(order)) throw refusal('22023', 'invalid_payload');
        if (
          order.length !== snapshot.categories.length ||
          new Set(order).size !== order.length ||
          order.some((id) => !snapshot.categories.some((c) => c.id === id))
        )
          throw refusal('22023', 'invalid_order');
        order.forEach((id, index) => {
          const c = snapshot.categories.find((x) => x.id === id)!;
          if (c.sort_order !== index) Object.assign(c, { sort_order: index, updated_at: now() });
        });
        return { response: {}, touched: { categories: allCategories() } };
      }
      case 'delete_category': {
        keys(payload, ['category_id', 'replacement_id']);
        const id = payload.category_id as string;
        if (!snapshot.categories.some((c) => c.id === id))
          throw refusal('P0002', 'category_not_found');
        const replacement = (payload.replacement_id as string | null | undefined) ?? null;
        if (
          replacement !== null &&
          (replacement === id || !snapshot.categories.some((c) => c.id === replacement))
        )
          throw refusal('P0002', 'category_not_found');
        const products = snapshot.products.filter((p) => p.category_id === id);
        const items = snapshot.shopping.filter((i) => i.category_id === id);
        for (const p of products) Object.assign(p, { category_id: replacement, updated_at: now() });
        for (const i of items)
          Object.assign(i, { category_id: replacement, version: i.version + 1, updated_at: now() });
        snapshot.categories = snapshot.categories.filter((c) => c.id !== id);
        renumber();
        return {
          response: { category_id: id, deleted: true },
          touched: {
            products: products.map((p) => p.id),
            shopping: items.map((i) => i.id),
            removed_categories: [id],
            categories: allCategories(),
          },
        };
      }
      default:
        throw refusal('22023', 'unknown_action');
    }
  }

  function changes(touched: Touched) {
    const products = new Set(touched.products ?? []);
    const shopping = new Set(touched.shopping ?? []);
    const categories = new Set(touched.categories ?? []);
    return {
      products: structuredClone(snapshot.products.filter((p) => products.has(p.id))),
      marks: structuredClone(snapshot.marks.filter((m) => products.has(m.product_id))) as MarkRow[],
      shopping: structuredClone(snapshot.shopping.filter((i) => shopping.has(i.id))),
      members: touched.members ? structuredClone(snapshot.members) : [],
      categories: structuredClone(
        snapshot.categories
          .filter((c) => categories.has(c.id))
          .sort((a, b) => a.sort_order - b.sort_order),
      ),
      removed: {
        products: [...new Set(touched.removed_products ?? [])],
        shopping: [...new Set(touched.removed_shopping ?? [])],
        categories: [...new Set(touched.removed_categories ?? [])],
      },
    };
  }

  return {
    actor,
    /** Same order as get_reserve_snapshot: categories, products by name, shopping by age. */
    snapshot(): ReserveSnapshot {
      const copy = structuredClone(snapshot);
      copy.categories.sort((a, b) => a.sort_order - b.sort_order);
      // ORDER BY name, id: a missing name sorts last, as in PostgreSQL.
      copy.products.sort((a, b) =>
        a.name === b.name
          ? a.id < b.id
            ? -1
            : 1
          : a.name === null
            ? 1
            : b.name === null || a.name < b.name
              ? -1
              : 1,
      );
      copy.marks.sort((a, b) => (a.product_id < b.product_id ? -1 : 1));
      copy.shopping.sort((a, b) =>
        a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1,
      );
      return copy;
    },
    /** Same as get_reserve_revision for a member. */
    revision: () => snapshot.reserve.revision,
    /** Simulates the 30-day purge of one receipt (private.finish_request). */
    expire(requestId: string) {
      if (receipts.delete(requestId)) tombstones.add(requestId);
    },
    execute(requestId: string, command: ReserveCommand): MutationReceipt {
      const { data: _bytes, ...payload } = command.payload as Record<string, unknown>;
      const params = JSON.stringify({ action: command.action, payload });
      const cached = receipts.get(requestId);
      if (cached) {
        if (cached.params !== params) throw refusal('22023', 'idempotency_key_reused');
        return structuredClone(cached.receipt);
      }
      if (tombstones.has(requestId)) throw refusal('22023', 'request_expired');
      // Transactional: a refused command leaves the reserve untouched.
      const previous = structuredClone(snapshot);
      const previousScans = structuredClone(scans);
      try {
        const result = apply(requestId, command);
        if (!result.unchanged)
          snapshot.reserve = {
            ...snapshot.reserve,
            revision: snapshot.reserve.revision + 1,
            updated_at: now(),
          };
        const receipt = {
          ...result.response,
          revision: snapshot.reserve.revision,
          changes: changes(result.touched),
        } as MutationReceipt;
        receipts.set(requestId, { params, receipt: structuredClone(receipt) });
        return receipt;
      } catch (error) {
        snapshot = previous;
        scans = previousScans;
        throw error;
      }
    },
  };
}

/** Removes the write journal of the fixture account (localStorage), keeping preferences. */
export function clearFixtureJournal() {
  clearPrivateIntents(localStorage);
}
/**
 * A fresh in-memory server per page. Its journal starts empty unless keepJournal: entries
 * left by a previous page refer to a server that no longer exists.
 */
export function memoryReserve(
  initial: State,
  {
    keepJournal = false,
    members = [],
  }: {
    keepJournal?: boolean;
    /** Other members (and first names) of the synthetic reserve; the tester is the owner. */
    members?: { user_id: string; display_name?: string | null }[];
  } = {},
) {
  if (!keepJournal) clearFixtureJournal();
  const start = snapshotFromState(initial);
  for (const member of members) {
    const known = start.members.find((m) => m.user_id === member.user_id);
    if (known) known.display_name = member.display_name ?? null;
    else
      start.members.push({
        reserve_id: RESERVE,
        user_id: member.user_id,
        role: 'member',
        joined_at: start.reserve.created_at,
        display_name: member.display_name ?? null,
      });
  }
  const rules = memoryBackend(start);
  let online = true;
  let failure: Failure = 'none';
  let gate: (() => void) | null = null;
  let latency = 0;
  const requests: { id: string; action: string; payload: unknown; at: number }[] = [];
  // No latency: answer within the same task, as before the latency control existed.
  const delay = () =>
    latency ? new Promise((resolve) => setTimeout(resolve, latency)) : Promise.resolve();

  const backend = {
    createReserve: async () => {
      throw Error('Outside fixture scope');
    },
    getSnapshot: async () => {
      if (!online) throw new BackendError('Hors ligne.', 'unavailable');
      await delay();
      return rules.snapshot();
    },
    getRevision: async () => {
      if (!online) throw new BackendError('Hors ligne.', 'unavailable');
      await delay();
      return rules.revision();
    },
    execute: async (requestId, _reserve, command) => {
      requests.push({
        id: requestId,
        action: command.action,
        payload: command.payload,
        at: Date.now(),
      });
      await delay();
      if (gate)
        await new Promise<void>((resolve) => {
          gate = resolve;
        });
      if (failure !== 'none')
        throw new BackendError('La réserve a changé. Actualisez avant de réessayer.', failure);
      return rules.execute(requestId, command);
    },
  } satisfies ReserveBackend;

  const store = new SharedPantryStore(backend, 'tester', RESERVE, localStorage, () => online);
  const controls = {
    store,
    /** Every mutate_reserve call received, in order (retries included). */
    requests,
    /** Simulated network latency before each RPC, in milliseconds. */
    latency: (ms: number) => {
      latency = ms;
    },
    /** Executes a command as the other member, outside this page's store. */
    remote: (command: ReserveCommand) => rules.execute(crypto.randomUUID(), command),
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
    snapshot: () => rules.snapshot(),
    /** Server state in the client's domain shape, for assertions. */
    state: (): State => snapshotState(rules.snapshot(), 'name'),
  };
  return controls;
}
export type FixtureControls = ReturnType<typeof memoryReserve>;
declare global {
  interface Window {
    fixture: FixtureControls;
    clearFixtureJournal: () => void;
  }
}
if (typeof window !== 'undefined') window.clearFixtureJournal = clearFixtureJournal;
