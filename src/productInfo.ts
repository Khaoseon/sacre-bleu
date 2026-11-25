/** Public product metadata only. No inventory, user or storage dependency. */
export interface ExternalReference {
  provider: 'open-food-facts';
  barcode: string;
  imageUrl?: string;
}
export interface ProductSuggestion {
  name?: string;
  brand?: string;
  size?: number;
  unit?: 'g' | 'kg' | 'ml' | 'L' | 'pièce';
  /** Default category key proposed from the OFF taxonomy (see offCategoryKey). */
  categoryKey?: string;
  packageText?: string;
  external: ExternalReference;
}
export type LookupResult =
  | { status: 'found'; product: ProductSuggestion }
  | { status: 'missing' }
  | {
      status: 'unavailable';
      reason: 'network' | 'invalid' | 'rate-limit' | 'cooldown' | 'auth' | 'disabled';
    };
export interface LookupSlot {
  allowed: boolean;
  reason: 'cooldown' | 'rate-limit';
  retryAfterSeconds: number;
}
export interface LookupStatus {
  reason: 'unknown' | 'cooldown' | 'rate-limit' | 'network' | 'auth';
  until: number;
}
export interface ProductProvider {
  lookup(barcode: string, signal: AbortSignal): Promise<LookupResult>;
  subscribe?: (listener: () => void) => () => void;
  getStatus?: () => LookupStatus;
}
export const isLookupBarcode = (code: string) => /^\d{4,32}$/.test(code);
export const sourceUrl = (code: string) => `https://world.openfoodfacts.org/product/${code}`;
export function imageUrl(value: unknown): string | undefined {
  // Strict allowlist, no credentials, port, query, fragment or redirect service.
  return typeof value === 'string' &&
    value.length <= 512 &&
    /^https:\/\/images\.openfoodfacts\.org\/images\/products\/[a-zA-Z0-9/_.-]+\.(?:jpg|jpeg|png|webp)$/.test(
      value,
    ) &&
    !value.includes('..')
    ? value
    : undefined;
}
export function isExternalReference(value: unknown): value is ExternalReference {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    r.provider === 'open-food-facts' &&
    typeof r.barcode === 'string' &&
    isLookupBarcode(r.barcode) &&
    (r.imageUrl === undefined || imageUrl(r.imageUrl) === r.imageUrl) &&
    Object.keys(r).every((key) => ['provider', 'barcode', 'imageUrl'].includes(key))
  );
}
export const record = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const text = (v: unknown, max: number) => {
  if (typeof v !== 'string') return undefined;
  const s = v
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s && s.length <= max ? s : undefined;
};

/** A multipack describes one stock package: 6 × 125 g becomes 750 g, never six stock units. */
export function parsePackage(value: unknown): Pick<ProductSuggestion, 'size' | 'unit'> {
  const s = text(value, 100)?.toLowerCase();
  if (!s) return {};
  const match = s.match(
    /^(?:(\d{1,3})\s*[x×*]\s*)?(\d+(?:[.,]\d+)?)\s*(kg|g|mg|ml|cl|dl|l|pièces?|pcs?)$/,
  );
  if (!match) return {};
  const count = match[1] ? Number(match[1]) : 1;
  const unit = match[3];
  const factor = unit === 'mg' ? 0.001 : unit === 'cl' ? 10 : unit === 'dl' ? 100 : 1;
  const exactSize = count * Number(match[2].replace(',', '.')) * factor;
  const size = Math.round(exactSize * 100) / 100;
  if (Math.abs(exactSize - size) > 0.0000001) return {};
  if (count < 1 || size < 0.01 || size > 99999) return {};
  return {
    size,
    unit:
      unit === 'l'
        ? 'L'
        : ['mg', 'g'].includes(unit)
          ? 'g'
          : ['ml', 'cl', 'dl'].includes(unit)
            ? 'ml'
            : unit === 'kg'
              ? 'kg'
              : 'pièce',
  };
}

export function parseOffProduct(value: unknown, barcode: string): LookupResult {
  const data = record(value);
  if (!data || !['success', 'success_with_warnings'].includes(String(data.status)))
    return { status: 'unavailable', reason: 'invalid' };
  const p = record(data.product);
  if (
    !p ||
    typeof p.code !== 'string' ||
    // OFF normalizes UPC-A to EAN-13. Preserve the caller's original string.
    (p.code !== barcode &&
      !(barcode.length === 12 && p.code === `0${barcode}`) &&
      !(barcode.length === 13 && barcode.startsWith('0') && p.code === barcode.slice(1)))
  )
    return { status: 'unavailable', reason: 'invalid' };
  const packageText = text(p.quantity, 100);
  const categoryKey = offCategoryKey(Array.isArray(p.categories_tags) ? p.categories_tags : []);
  return {
    status: 'found',
    product: {
      name: text(p.product_name_fr, 120) ?? text(p.product_name, 120),
      brand: text(p.brands, 80),
      ...parsePackage(packageText),
      packageText,
      categoryKey,
      external: { provider: 'open-food-facts', barcode, imageUrl: imageUrl(p.image_front_url) },
    },
  };
}

// OFF taxonomy tags to default category keys, most specific first. Identifiers only,
// never substring or name matching.
const offCategories: [string, string[]][] = [
  ['alcools', ['en:alcoholic-beverages', 'en:wines', 'en:beers', 'en:spirits']],
  ['surgeles', ['en:frozen-foods']],
  ['conserves', ['en:canned-foods', 'en:canned-vegetables', 'en:canned-fishes']],
  ['legumineuses', ['en:legumes', 'en:pulses']],
  ['petit-dejeuner', ['en:breakfast-cereals', 'en:breakfasts', 'en:spreads', 'en:mueslis']],
  ['feculents', ['en:pastas', 'en:rices', 'en:noodles', 'en:cereals-and-potatoes', 'en:cereals']],
  ['sauces', ['en:sauces', 'en:condiments', 'en:tomato-sauces']],
  ['epices', ['en:spices', 'en:salts', 'en:herbs', 'en:cooking-helpers']],
  ['patisserie', ['en:flours', 'en:baking-decorations', 'en:sugars', 'en:dessert-mixes']],
  ['pain', ['en:breads', 'en:viennoiseries']],
  ['cremerie', ['en:dairies', 'en:cheeses', 'en:eggs', 'en:creams']],
  ['viandes-poissons', ['en:meats', 'en:fishes', 'en:seafood']],
  ['fruits-legumes', ['en:fresh-vegetables', 'en:fresh-fruits', 'en:fruits', 'en:vegetables']],
  ['sucre', ['en:sweet-snacks', 'en:biscuits', 'en:chocolates', 'en:confectioneries']],
  ['aperitif', ['en:salty-snacks', 'en:appetizers', 'en:crisps']],
  ['boissons', ['en:beverages', 'en:waters', 'en:juices']],
];
export function offCategoryKey(tags: unknown[]): string | undefined {
  const set = new Set(tags.map(String));
  return offCategories.find(([, keys]) => keys.some((k) => set.has(k)))?.[0];
}

/** Validate the normalized Edge response again at the browser trust boundary. */
export function parseLookupResult(value: unknown, barcode: string): LookupResult {
  const r = record(value);
  if (r?.status === 'missing') return { status: 'missing' };
  if (
    r?.status === 'unavailable' &&
    ['network', 'invalid', 'rate-limit', 'cooldown', 'auth', 'disabled'].includes(String(r.reason))
  )
    return {
      status: 'unavailable',
      reason: r.reason as Extract<LookupResult, { status: 'unavailable' }>['reason'],
    };
  const p = record(r?.product);
  if (
    r?.status !== 'found' ||
    !p ||
    !isExternalReference(p.external) ||
    p.external.barcode !== barcode
  )
    return { status: 'unavailable', reason: 'invalid' };
  return {
    status: 'found',
    product: {
      name: text(p.name, 120),
      brand: text(p.brand, 80),
      ...parsePackage(typeof p.size === 'number' ? `${p.size} ${String(p.unit)}` : undefined),
      packageText: text(p.packageText, 100),
      categoryKey:
        typeof p.categoryKey === 'string' && /^[a-z][a-z-]{1,39}$/.test(p.categoryKey)
          ? p.categoryKey
          : undefined,
      external: p.external,
    },
  };
}
