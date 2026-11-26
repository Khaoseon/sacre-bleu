import { describe, expect, it } from 'vitest';
import { applyReceipt, patchable } from './receipts';
import type { MutationReceipt, ReserveSnapshot } from './contracts';

type Product = ReserveSnapshot['products'][number];
const product = (id: string, quantity: number, name = id): Product => ({
  id,
  reserve_id: 'r',
  name,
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
  minimum: 2,
  target: null,
  updated_at: '',
});
const mark = (product_id: string) => ({
  product_id,
  reserve_id: 'r',
  checked: true,
  dismissed: false,
  quantity_offset: 0,
  version: 1,
  updated_at: '',
});
const base: ReserveSnapshot = {
  reserve: { id: 'r', name: 'R', owner_id: 'u', revision: 4, created_at: '', updated_at: '' },
  members: [],
  categories: [],
  products: [product('a', 1), product('b', 5), product('c', 0)],
  marks: [mark('a'), mark('c')],
  shopping: [],
};
const empty = { products: [], marks: [], shopping: [], categories: [] };
const removed = { products: [], shopping: [], categories: [] };

describe('receipt application', () => {
  it('replaces changed rows in place, drops removed ones and their marks, appends new ones', () => {
    const receipt: MutationReceipt = {
      revision: 5,
      changes: {
        ...empty,
        products: [product('a', 3), product('d', 2)],
        marks: [],
        removed: { ...removed, products: ['c'] },
      },
    };
    const next = applyReceipt(base, receipt);
    expect(next.reserve.revision).toBe(5);
    expect(next.products.map((p) => [p.id, p.quantity])).toEqual([
      ['a', 3],
      ['b', 5],
      ['d', 2],
    ]);
    // a is listed without a mark: its mark is gone; c is removed with its mark.
    expect(next.marks).toEqual([]);
    expect(base.products[0].quantity).toBe(1);
  });
  it('only follows the snapshot it was written after, with complete changes', () => {
    const changes = { ...empty, removed };
    expect(patchable(base, { revision: 5, changes })).toBe(true);
    expect(patchable(base, { revision: 6, changes })).toBe(false);
    expect(patchable(base, { revision: 4, changes })).toBe(false);
    expect(patchable(base, { revision: 5 })).toBe(false);
    expect(patchable(base, { revision: 5, changes: { ...changes, marks: undefined } })).toBe(false);
    expect(() => applyReceipt(base, { revision: 6, changes })).toThrow();
  });
});
