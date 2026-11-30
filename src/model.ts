import type { ExternalReference } from './productInfo';
export type Unit = 'g' | 'kg' | 'ml' | 'L' | 'pièce';
/** A category of the reserve's own taxonomy. Default ones have a key and no name until renamed. */
export interface Category {
  id: string;
  key: string | null;
  name: string | null;
  icon: string;
  sortOrder: number;
}
export type Sort = 'name' | 'recent';
export interface Product {
  id: string;
  /** Empty while a product to complete has no name yet (see incomplete). */
  name: string;
  /** Waiting in « À compléter » since this ISO date: created by a scan, not yet reviewed. */
  incompleteSince?: string;
  barcode?: string;
  /** Other codes of the same product (old and new packaging), oldest first. */
  barcodes?: string[];
  brand?: string;
  size?: number;
  unit?: Unit;
  photo?: string;
  /** Opaque shared locator; never treated as an image URL. */
  privatePhotoPath?: string;
  privatePhotoVersion?: number;
  /** Editor-only intent: undefined preserves, null removes, JPEG data URL replaces. */
  photoChange?: string | null;
  external?: ExternalReference;
  category?: Category;
  quantity: number;
  /** Alert threshold: in alert while quantity < minimum. */
  minimum?: number;
  /** Optional quantity to buy back to; without it, buy back to the threshold. */
  target?: number;
  updatedAt: string;
}
/** Server state of an automatic line (never the line itself, which is computed). */
export interface ShoppingMark {
  productId: string;
  checked: boolean;
  dismissed: boolean;
  /** Household correction relative to the automatic quantity. */
  offset: number;
}
export interface ShoppingItem {
  id: string;
  productId?: string;
  /** Free items only; a linked item shows its product's category. */
  category?: Category;
  name: string;
  quantity: number;
  checked: boolean;
  /** Account that added a manual line (unknown for older lines). */
  createdBy?: string;
  /** Computed line of a product in alert (id: autoLineId(productId)). */
  automatic?: true;
}
export interface State {
  version: 1;
  revision: number;
  categories: Category[];
  products: Product[];
  /** Displayed list: manual items followed by the automatic lines (see shoppingLines). */
  shopping: ShoppingItem[];
  marks?: ShoppingMark[];
  sort: Sort;
}
export class StaleOperationError extends Error {}
export interface ScanOperation {
  id: string;
  productId: string;
  mode: 1 | -1;
  quantity: number;
  revision: number; // Last successfully persisted revision; rebound by the caller after commit.
  baseline: State; // Starting catalogue used to project the absolute processed quantity.
  before: State; // Undo target; excludes the new product when the scan created it.
}
export interface ScanResult {
  state: State;
  operation: ScanOperation;
}
/** Default taxonomy (same keys, order and icons as private.default_categories in SQL). */
export const defaultCategoryKeys = [
  ['fruits-legumes', 'apple'],
  ['cremerie', 'milk'],
  ['viandes-poissons', 'fish'],
  ['surgeles', 'snowflake'],
  ['pain', 'croissant'],
  ['feculents', 'wheat'],
  ['legumineuses', 'bean'],
  ['conserves', 'soup'],
  ['sauces', 'chef-hat'],
  ['epices', 'leaf'],
  ['petit-dejeuner', 'coffee'],
  ['patisserie', 'cake-slice'],
  ['sucre', 'cookie'],
  ['aperitif', 'popcorn'],
  ['boissons', 'cup-soda'],
  ['alcools', 'wine'],
  ['hygiene', 'bath'],
  ['entretien', 'spray-can'],
] as const;
/** French source label of each default key; translated for display by the i18n catalog. */
export const defaultCategoryLabels: Record<string, string> = {
  'fruits-legumes': 'Fruits et légumes',
  cremerie: 'Crèmerie et œufs',
  'viandes-poissons': 'Viandes et poissons',
  surgeles: 'Surgelés',
  pain: 'Pain et viennoiseries',
  feculents: 'Pâtes, riz et féculents',
  legumineuses: 'Légumineuses',
  conserves: 'Conserves et bocaux',
  sauces: 'Sauces et condiments',
  epices: 'Épices et aides culinaires',
  'petit-dejeuner': 'Petit-déjeuner',
  patisserie: 'Farines et pâtisserie',
  sucre: 'Sucré et biscuits',
  aperitif: 'Apéritif et snacks',
  boissons: 'Boissons',
  alcools: 'Vins et alcools',
  hygiene: 'Hygiène et beauté',
  entretien: 'Entretien et maison',
};
/** Synthetic default taxonomy for fixtures and tests (ids are not server ids). */
export function defaultCategories(): Category[] {
  return defaultCategoryKeys.map(([key, icon], sortOrder) => ({
    id: `category-${key}`,
    key,
    name: null,
    icon,
    sortOrder,
  }));
}
/** Stored, untranslated identity of a category: its name, else its default key. */
export const categoryText = (c: Category) => c.name ?? c.key ?? '';
export const units: Unit[] = ['g', 'kg', 'ml', 'L', 'pièce'];
export const MAX_QUANTITY = 9999;
// Portable user backup. No membership, session, secret, receipt or server version.
export interface UserBackup {
  format: 'sacre-bleu';
  version: 2;
  exportedAt: string;
  products: {
    id: string;
    name: string;
    barcode: string | null;
    brand: string | null;
    size: number | null;
    unit: Unit | null;
    /** Category name, or default category key; never translated. */
    category: string | null;
    quantity: number;
    minimum: number | null;
    target: number | null;
    off_barcode: string | null;
    off_image_url: string | null;
    updatedAt: string;
  }[];
  shopping: {
    id: string;
    product_id: string | null;
    name: string;
    quantity: number;
    checked: boolean;
  }[];
}
export const BACKUP_MAX_BYTES = 2_000_000;
export const BACKUP_MAX_ROWS = 2000;
export function validateBackup(value: unknown): UserBackup {
  const fail = (): never => {
    throw new Error(
      'Sauvegarde invalide ou version non prise en charge. Aucun changement appliqué.',
    );
  };
  const object = (v: unknown, keys: string[]): Record<string, unknown> => {
    if (
      !v ||
      typeof v !== 'object' ||
      Array.isArray(v) ||
      Object.keys(v).length !== keys.length ||
      Object.keys(v).some((k) => !keys.includes(k))
    )
      return fail();
    return v as Record<string, unknown>;
  };
  const uuid = (v: unknown): v is string =>
    typeof v === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
  const text = (v: unknown, max: number) =>
    typeof v === 'string' && v.trim().length > 0 && v.length <= max;
  const count = (v: unknown) =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_QUANTITY;
  const date = (v: unknown) =>
    typeof v === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) &&
    Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString() === v;
  const root = object(value, ['format', 'version', 'exportedAt', 'products', 'shopping']);
  if (
    root.format !== 'sacre-bleu' ||
    root.version !== 2 ||
    !date(root.exportedAt) ||
    !Array.isArray(root.products) ||
    !Array.isArray(root.shopping) ||
    root.products.length > BACKUP_MAX_ROWS ||
    root.shopping.length > BACKUP_MAX_ROWS
  )
    return fail();
  const ids = new Set<string>(),
    codes = new Set<string>(),
    shoppingIds = new Set<string>(),
    links = new Set<string>();
  for (const value of root.products) {
    const p = object(value, [
      'id',
      'name',
      'barcode',
      'brand',
      'size',
      'unit',
      'category',
      'quantity',
      'minimum',
      'target',
      'off_barcode',
      'off_image_url',
      'updatedAt',
    ]);
    if (
      !uuid(p.id) ||
      ids.has(p.id) ||
      !text(p.name, 120) ||
      !count(p.quantity) ||
      !(p.minimum === null || count(p.minimum)) ||
      !(
        p.target === null ||
        (count(p.target) && typeof p.minimum === 'number' && (p.target as number) >= p.minimum)
      ) ||
      !(p.brand === null || text(p.brand, 80)) ||
      !(
        p.barcode === null ||
        (typeof p.barcode === 'string' && /^\d{4,32}$/.test(p.barcode) && !codes.has(p.barcode))
      ) ||
      !(
        (p.size === null && p.unit === null) ||
        (typeof p.size === 'number' &&
          Number.isFinite(p.size) &&
          p.size > 0 &&
          p.size <= 99999 &&
          units.includes(p.unit as Unit))
      ) ||
      !(p.category === null || text(p.category, 40)) ||
      !(
        p.off_barcode === null ||
        (typeof p.off_barcode === 'string' && /^\d{4,32}$/.test(p.off_barcode))
      ) ||
      !(
        p.off_image_url === null ||
        (typeof p.off_image_url === 'string' &&
          p.off_image_url.length <= 512 &&
          /^https:\/\/images\.openfoodfacts\.org\/images\/products\/[a-zA-Z0-9/_.-]+\.(jpg|jpeg|png|webp)$/.test(
            p.off_image_url,
          ) &&
          !p.off_image_url.includes('..') &&
          p.off_barcode !== null)
      ) ||
      !date(p.updatedAt)
    )
      return fail();
    ids.add(p.id);
    if (p.barcode) codes.add(p.barcode as string);
  }
  for (const value of root.shopping) {
    const s = object(value, ['id', 'product_id', 'name', 'quantity', 'checked']);
    if (
      !uuid(s.id) ||
      shoppingIds.has(s.id) ||
      !text(s.name, 120) ||
      !count(s.quantity) ||
      typeof s.checked !== 'boolean' ||
      (!s.checked && s.quantity === 0) ||
      !(s.product_id === null || (typeof s.product_id === 'string' && ids.has(s.product_id))) ||
      (!s.checked && s.product_id !== null && links.has(s.product_id as string))
    )
      return fail();
    shoppingIds.add(s.id);
    if (!s.checked && s.product_id) links.add(s.product_id as string);
  }
  return value as UserBackup;
}
export function parseBackup(raw: string): UserBackup {
  if (new TextEncoder().encode(raw).length > BACKUP_MAX_BYTES)
    throw new Error('Fichier trop volumineux (2 Mo maximum).');
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('Fichier JSON illisible. Aucun changement appliqué.');
  }
  return validateBackup(value);
}
export const id = () => crypto.randomUUID();
export const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('fr');
export function integer(value: number) {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_QUANTITY)
    throw new Error('La quantité doit être un entier entre 0 et 9 999.');
  return value;
}
export function changeStock(state: State, productId: string, delta: 1 | -1, scan = false): State {
  if (scan) return applyScanQuantity(state, productId, delta, 1);
  const product = state.products.find((p) => p.id === productId);
  if (!product) throw new Error('Ce produit n’existe plus.');
  if (delta < 0 && product.quantity === 0) throw new Error('Ce produit est déjà épuisé.');
  integer(product.quantity + delta);
  return {
    ...state,
    products: state.products.map((p) =>
      p.id === productId
        ? { ...p, quantity: p.quantity + delta, updatedAt: new Date().toISOString() }
        : p,
    ),
  };
}
// Project an absolute total from the baseline, never from a previous deduction.
// The caller persists stock and shopping together before publishing the operation.
function applyScanQuantity(state: State, productId: string, mode: 1 | -1, quantity: number): State {
  integer(quantity);
  if (quantity < 1)
    throw new Error(
      'Le dernier scan doit traiter au moins un exemplaire. Utilisez Annuler pour revenir à zéro.',
    );
  const product = state.products.find((p) => p.id === productId);
  if (!product) throw new Error('Ce produit n’existe plus.');
  const stock = product.quantity + mode * quantity;
  if (stock < 0)
    throw new Error(
      product.quantity === 0 ? 'Ce produit est déjà épuisé.' : 'Stock insuffisant pour ce retrait.',
    );
  integer(stock);
  let remaining = mode === 1 ? quantity : 0;
  return {
    ...state,
    products: state.products.map((p) =>
      p.id === productId ? { ...p, quantity: stock, updatedAt: new Date().toISOString() } : p,
    ),
    shopping: state.shopping.map((item) => {
      if (item.productId !== productId || item.checked || remaining === 0) return item;
      const deducted = Math.min(item.quantity, remaining);
      remaining -= deducted;
      return { ...item, quantity: item.quantity - deducted, checked: item.quantity === deducted };
    }),
  };
}
export function startScan(state: State, productId: string, mode: 1 | -1, quantity = 1): ScanResult {
  return {
    state: applyScanQuantity(state, productId, mode, quantity),
    operation: {
      id: id(),
      productId,
      mode,
      quantity,
      revision: state.revision,
      baseline: state,
      before: state,
    },
  };
}
export function scanQuantityLimit(operation: ScanOperation): number {
  const product = operation.baseline.products.find((p) => p.id === operation.productId);
  if (!product) throw new Error('Ce produit n’existe plus.');
  return operation.mode === 1 ? MAX_QUANTITY - product.quantity : product.quantity;
}
export function adjustScan(state: State, operation: ScanOperation, quantity: number): ScanResult {
  if (state.revision !== operation.revision)
    throw new StaleOperationError(
      'Le dernier scan a été invalidé par une autre modification. Scannez à nouveau.',
    );
  integer(quantity);
  if (quantity < 1)
    throw new Error(
      'Le dernier scan doit traiter au moins un exemplaire. Utilisez Annuler pour revenir à zéro.',
    );
  if (quantity === operation.quantity) return { state, operation };
  const projected = applyScanQuantity(
    operation.baseline,
    operation.productId,
    operation.mode,
    quantity,
  );
  return {
    state: { ...state, products: projected.products, shopping: projected.shopping },
    operation: { ...operation, quantity },
  };
}
export function saveProduct(state: State, product: Product): State {
  if (!product.name.trim()) throw new Error('Donnez un nom au produit.');
  integer(product.quantity);
  if (product.minimum !== undefined) integer(product.minimum);
  if (product.size !== undefined && (!Number.isFinite(product.size) || product.size <= 0))
    throw new Error('Le conditionnement doit être supérieur à zéro.');
  const barcode = product.barcode?.trim() || undefined;
  if (barcode && !/^\d{4,32}$/.test(barcode))
    throw new Error('Le code-barres doit contenir de 4 à 32 chiffres.');
  if (
    barcode &&
    state.products.some((p) => p.id !== product.id && productCodes(p).includes(barcode))
  )
    throw new Error('Ce code-barres appartient déjà à un autre produit.');
  const clean = {
    ...product,
    name: product.name.trim(),
    barcode,
    updatedAt: new Date().toISOString(),
  };
  return {
    ...state,
    products: state.products.some((p) => p.id === clean.id)
      ? state.products.map((p) => (p.id === clean.id ? clean : p))
      : [...state.products, clean],
  };
}
export function addShopping(
  state: State,
  name: string,
  quantity: number,
  productId?: string,
): State {
  if (!name.trim()) throw new Error('Saisissez un article.');
  integer(quantity);
  if (quantity === 0) throw new Error('Ajoutez au moins un emballage.');
  const existing = productId && state.shopping.find((i) => i.productId === productId && !i.checked);
  if (existing) {
    integer(existing.quantity + quantity);
    return {
      ...state,
      shopping: state.shopping.map((i) =>
        i.id === existing.id ? { ...i, quantity: i.quantity + quantity } : i,
      ),
    };
  }
  return {
    ...state,
    shopping: [
      ...state.shopping,
      { id: id(), name: name.trim(), quantity, productId, checked: false },
    ],
  };
}
export const inAlert = (p: Pick<Product, 'quantity' | 'minimum'>) =>
  p.minimum !== undefined && p.quantity < p.minimum;
/** Sous le seuil, on achète cible − stock ; sans cible, seuil − stock. */
export const automaticQuantity = (p: Pick<Product, 'quantity' | 'minimum' | 'target'>) =>
  inAlert(p) ? (p.target ?? p.minimum!) - p.quantity : 0;
export const autoLineId = (productId: string) => `auto:${productId}`;
export const autoLineProduct = (id: string) => (id.startsWith('auto:') ? id.slice(5) : null);
/**
 * One line per product. A product in alert is shown as its automatic line unless a manual
 * linked item exists (the manual line wins) or the line was dismissed. Quantity of an
 * automatic line: automatic quantity plus the household correction, at least one.
 */
export function shoppingLines(
  products: Product[],
  marks: ShoppingMark[],
  items: ShoppingItem[],
): ShoppingItem[] {
  const byProduct = new Map(marks.map((m) => [m.productId, m]));
  const manual = new Set(items.map((i) => i.productId).filter(Boolean));
  const automatic = products
    .filter((p) => inAlert(p) && !manual.has(p.id) && !byProduct.get(p.id)?.dismissed)
    .map((p): ShoppingItem => {
      const mark = byProduct.get(p.id);
      return {
        id: autoLineId(p.id),
        productId: p.id,
        name: p.name,
        quantity: Math.min(MAX_QUANTITY, Math.max(1, automaticQuantity(p) + (mark?.offset ?? 0))),
        checked: mark?.checked ?? false,
        automatic: true,
      };
    });
  return [...items, ...automatic];
}
/** Products in alert whose automatic line was dismissed, offered to be added back. */
export function suggestions(state: State) {
  const dismissed = new Set((state.marks ?? []).filter((m) => m.dismissed).map((m) => m.productId));
  return state.products
    .filter(
      (p) => inAlert(p) && dismissed.has(p.id) && !state.shopping.some((i) => i.productId === p.id),
    )
    .map((p) => ({ product: p, quantity: automaticQuantity(p) }));
}

/** Re-add to the current list, preserving the product link and accumulation rules. */
export function relistShopping(state: State, item: ShoppingItem): State {
  if (state.shopping.some((row) => row.id === item.id))
    throw new StaleOperationError('Cette opération ne peut plus être annulée.');
  integer(item.quantity);
  if (item.productId && !state.products.some((product) => product.id === item.productId))
    throw new StaleOperationError(
      'Le produit associé n’existe plus. Impossible de remettre cet article dans la liste.',
    );
  return addShopping(state, item.name, Math.max(1, item.quantity), item.productId);
}
/** category: 'Tout', 'none' (no category) or a category id. */
export function selectProducts(state: State, query: string, category = 'Tout') {
  return state.products
    .filter(
      (p) =>
        normalize([p.name, p.brand, p.barcode].filter(Boolean).join(' ')).includes(
          normalize(query),
        ) &&
        (category === 'Tout' || (category === 'none' ? !p.category : p.category?.id === category)),
    )
    .sort(
      (a, b) =>
        Number(a.quantity === 0) - Number(b.quantity === 0) ||
        (state.sort === 'recent'
          ? b.updatedAt.localeCompare(a.updatedAt)
          : a.name.localeCompare(b.name, 'fr')) ||
        a.name.localeCompare(b.name, 'fr'),
    );
}
export function deleteProduct(state: State, productId: string): State {
  return {
    ...state,
    products: state.products.filter((p) => p.id !== productId),
    shopping: state.shopping.map((i) =>
      i.productId === productId ? { ...i, productId: undefined } : i,
    ),
  };
}
export function undoOperation(current: State, before: State, expectedRevision: number): State {
  if (current.revision !== expectedRevision)
    throw new StaleOperationError('Cette opération ne peut plus être annulée.');
  return { ...before, revision: current.revision };
}
/** Camera reads are GTIN-8/12/13 strings; manual catalogue codes keep their existing contract. */
export function validCameraBarcode(code: string): boolean {
  if (!/^(?:\d{8}|\d{12}|\d{13})$/.test(code) || /^0+$/.test(code)) return false;
  let sum = 0;
  for (let i = code.length - 2, weight = 3; i >= 0; i--, weight = 4 - weight)
    sum += Number(code[i]) * weight;
  return (10 - (sum % 10)) % 10 === Number(code.at(-1));
}

// UPC-A and its EAN-13 representation identify the same item. Never rewrite stored codes.
export function barcodeIdentity(code: string): string {
  return code.length === 12 ? `0${code}` : code;
}

export function findProductByBarcode(products: Product[], code: string): Product | undefined {
  return (
    products.find((product) => productCodes(product).includes(code)) ??
    (validCameraBarcode(code) ? findByCode(products, code) : undefined)
  );
}

export const RELEASE_MS = 1000;
export const RELEASE_MISSES = 3;
/** One presentation, one intention. Timing alone never releases a code still being read. */
export class ScanRecognition {
  private held = '';
  private candidate = '';
  private hits = 0;
  private first = 0;
  private last = 0;
  private missingSince: number | null = null;
  private misses = 0;
  /** Last frame where any valid code was read (held or not); unknown after a pause. */
  private seen: number | null = null;

  suspend() {
    this.candidate = '';
    this.hits = 0;
    this.missingSince = null;
    this.misses = 0;
    this.seen = null;
  }

  hold(code: string, now?: number) {
    this.held = barcodeIdentity(code);
    this.suspend();
    if (now !== undefined) this.seen = now;
  }

  observe(code: string | null, now: number): string | null {
    if (code === null) {
      this.candidate = '';
      this.hits = 0;
      this.missingSince ??= now;
      this.misses++;
      // Released once the code has not been seen for 1 s, on at least 3 empty frames: a
      // phone decoding slowly (a frame every 300 ms) still re-arms a package taken away
      // 1.2 s. After a pause the absence is counted from the first empty frame only.
      const since = this.seen ?? this.missingSince;
      if (this.misses >= RELEASE_MISSES && now - since >= RELEASE_MS) this.held = '';
      return null;
    }
    if (!validCameraBarcode(code)) {
      this.suspend();
      return null;
    }
    this.missingSince = null;
    this.misses = 0;
    this.seen = now;
    const identity = barcodeIdentity(code);
    if (identity === this.held) {
      this.candidate = '';
      this.hits = 0;
      return null;
    }
    if (identity !== this.candidate || now - this.last > 500) {
      this.candidate = identity;
      this.hits = 0;
      this.first = now;
    }
    this.last = now;
    this.hits++;
    if (this.hits < 3 || now - this.first < 240) return null;
    this.hold(code, now);
    return code;
  }
}

// Phase 4: groups, putting away, direct quantities, several codes ---------------------

/** Every code of a product: its main code first, then its extra codes (oldest first). */
type Coded = { barcode?: string | null; barcodes?: string[] };
export function productCodes(p: Coded): string[] {
  return [p.barcode, ...(p.barcodes ?? [])].filter((code): code is string => !!code);
}
/** A product found by any of its codes; UPC-A and EAN-13 forms of one code match. */
export function findByCode<P extends Coded>(products: P[], code: string): P | undefined {
  const identity = barcodeIdentity(code);
  return (
    products.find((p) => productCodes(p).includes(code)) ??
    products.find((p) => productCodes(p).some((c) => barcodeIdentity(c) === identity))
  );
}
/** A run of rows under one category header; no category is « Sans catégorie », last. */
export interface Group<T> {
  category?: Category;
  items: T[];
}
function grouped<T>(items: T[], categoryOf: (item: T) => Category | undefined): Group<T>[] {
  const groups = new Map<string, Group<T>>();
  for (const item of items) {
    const category = categoryOf(item);
    const key = category?.id ?? '';
    if (!groups.has(key)) groups.set(key, { category, items: [] });
    groups.get(key)!.items.push(item);
  }
  return [...groups.values()].sort(
    (a, b) =>
      (a.category ? 0 : 1) - (b.category ? 0 : 1) ||
      (a.category?.sortOrder ?? 0) - (b.category?.sortOrder ?? 0),
  );
}
const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
/** The category a shopping line is shown under: that of its product, else its own. */
export function lineCategory(state: Pick<State, 'products'>, item: ShoppingItem) {
  if (item.productId) {
    const product = state.products.find((p) => p.id === item.productId);
    if (product) return product.category;
  }
  return item.category;
}
/** Shopping list by category (order of the reserve); checked lines sink to the bottom. */
export function shoppingGroups(state: Pick<State, 'products' | 'shopping'>) {
  return grouped(state.shopping, (item) => lineCategory(state, item)).map((group) => ({
    ...group,
    items: [...group.items].sort((a, b) => Number(a.checked) - Number(b.checked) || byName(a, b)),
  }));
}
/**
 * Stock by category: products to complete are shown apart (the « À compléter » box);
 * products by name, exhausted ones at the bottom of their group.
 */
export function stockGroups(
  state: Pick<State, 'products'>,
  { query = '', lowOnly = false }: { query?: string; lowOnly?: boolean } = {},
) {
  const wanted = normalize(query.trim());
  const products = state.products.filter(
    (p) =>
      !p.incompleteSince &&
      (!lowOnly || inAlert(p)) &&
      (!wanted ||
        normalize([p.name, p.brand, ...productCodes(p)].filter(Boolean).join(' ')).includes(
          wanted,
        )),
  );
  return grouped(products, (p) => p.category).map((group) => ({
    ...group,
    items: [...group.items].sort(
      (a, b) => Number(a.quantity === 0) - Number(b.quantity === 0) || byName(a, b),
    ),
  }));
}
/**
 * « Fixer à N » : the delta that brings the confirmed quantity plus what is already pending
 * to N. Sent through the same batch as the ± taps, never as an absolute value.
 */
export function deltaToReach(confirmed: number, pending: number, target: number): number {
  integer(target);
  return target - (confirmed + pending);
}
/** Where a quantity stands against its threshold and target (stock row gauge). */
export function stockLevel(p: Pick<Product, 'quantity' | 'minimum' | 'target'>) {
  if (p.minimum === undefined) return { state: 'untracked' as const, ratio: 0 };
  const full = Math.max(1, p.target ?? p.minimum);
  return {
    state: inAlert(p) ? ('low' as const) : ('ok' as const),
    ratio: Math.min(1, p.quantity / full),
  };
}
/** One line of « Ranger les courses »: the quantity that enters, or « Pas trouvé ». */
export interface PutAwayChoice {
  quantity: number;
  found: boolean;
}
export interface PutAwayPlan {
  entries: { product_id: string; quantity: number }[];
  items: string[];
  marks: string[];
  unchecked_items: string[];
  unchecked_marks: string[];
}
/**
 * The single put_away payload for the checked lines. A found product line enters its
 * quantity (summed per product: one entry per product); a found free item only leaves the
 * list; a line not found stays in the list, unchecked. Throws on a quantity outside 1…9999.
 */
export function putAwayPlan(
  state: Pick<State, 'products' | 'shopping'>,
  choices: Record<string, PutAwayChoice>,
): PutAwayPlan {
  const plan: PutAwayPlan = {
    entries: [],
    items: [],
    marks: [],
    unchecked_items: [],
    unchecked_marks: [],
  };
  const totals = new Map<string, number>();
  for (const line of state.shopping.filter((item) => item.checked)) {
    const choice = choices[line.id] ?? { quantity: line.quantity, found: true };
    const product = line.productId
      ? state.products.find((p) => p.id === line.productId)
      : undefined;
    if (!choice.found) {
      if (line.automatic) plan.unchecked_marks.push(line.productId!);
      else plan.unchecked_items.push(line.id);
      continue;
    }
    if (line.automatic) plan.marks.push(line.productId!);
    else plan.items.push(line.id);
    if (!product) continue;
    integer(choice.quantity);
    if (choice.quantity < 1) throw new Error('La quantité doit être un entier entre 1 et 9 999.');
    totals.set(product.id, (totals.get(product.id) ?? 0) + choice.quantity);
  }
  for (const [productId, quantity] of totals) {
    integer(quantity);
    plan.entries.push({ product_id: productId, quantity });
  }
  return plan;
}
/** The initial shown on a manual line: first letter of the first name of its author. */
export function initial(name: string | null | undefined): string {
  const first = name?.trim().match(/\p{L}|\p{N}/u)?.[0];
  return first ? first.toLocaleUpperCase('fr') : '';
}
