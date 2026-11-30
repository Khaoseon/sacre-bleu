// Business contract of mutate_reserve, written once and run against BOTH backends:
//   - scripts/backend/contract.memory.test.ts: the in-memory backend of the browser fixtures;
//   - scripts/backend/contract.stack.test.ts: the real SQL on the local Supabase stack.
// A rule changed on one side only makes one of the two runs fail.
import { expect } from 'vitest';
import type { MutationReceipt, ReserveCommand, ReserveSnapshot } from '../../src/backend/contracts';
import { applyReceipt, patchable } from '../../src/backend/receipts';

export interface Refusal {
  /** SQLSTATE class (40001 for conflicts). */
  code: string;
  /** Stable server code. */
  reason: string;
}
export interface Backend {
  execute(requestId: string, command: ReserveCommand): Promise<MutationReceipt>;
  snapshot(): Promise<ReserveSnapshot>;
  /** get_reserve_revision. */
  revision(): Promise<number | null>;
  /** Purges one receipt as the 30-day retention would, leaving its tombstone. */
  expire(requestId: string): Promise<void>;
}
export interface Context {
  /** Stable random UUID for a symbolic name, within one scenario. */
  id(name: string): string;
  run(action: string, payload: object, request?: string): Promise<MutationReceipt>;
  refuse(action: string, payload: object, request?: string): Promise<Refusal>;
  state(): Promise<ReserveSnapshot>;
  category(key: string): Promise<string>;
  stock(product: string): Promise<number>;
  mark(product: string): Promise<ReserveSnapshot['marks'][number] | undefined>;
  revision(): Promise<number | null>;
  expire(request: string): Promise<void>;
}

export function context(backend: Backend, normalize: (error: unknown) => Refusal): Context {
  const ids = new Map<string, string>();
  const id = (name: string) => {
    if (!ids.has(name)) ids.set(name, crypto.randomUUID());
    return ids.get(name)!;
  };
  const command = (action: string, payload: object) =>
    ({ action, payload }) as unknown as ReserveCommand;
  return {
    id,
    run: (action, payload, request) =>
      backend.execute(request ? id(request) : crypto.randomUUID(), command(action, payload)),
    async refuse(action, payload, request) {
      try {
        await backend.execute(
          request ? id(request) : crypto.randomUUID(),
          command(action, payload),
        );
      } catch (error) {
        return normalize(error);
      }
      throw new Error(`${action} was expected to be refused`);
    },
    state: () => backend.snapshot(),
    async category(key) {
      const found = (await backend.snapshot()).categories.find((c) => c.key === key);
      if (!found) throw new Error(`No default category ${key}`);
      return found.id;
    },
    async stock(product) {
      return (await backend.snapshot()).products.find((p) => p.id === id(product))!.quantity;
    },
    async mark(product) {
      return (await backend.snapshot()).marks.find((m) => m.product_id === id(product));
    },
    revision: () => backend.revision(),
    expire: (request) => backend.expire(id(request)),
  };
}

const sorted = (values: string[]) => [...values].sort();
/** Snapshot content without the orders a patched snapshot may not reproduce (DB collation). */
const content = (snapshot: ReserveSnapshot) => ({
  ...snapshot,
  reserve: { ...snapshot.reserve, updated_at: '' },
  products: [...snapshot.products].sort((a, b) => (a.id < b.id ? -1 : 1)),
  shopping: [...snapshot.shopping].sort((a, b) => (a.id < b.id ? -1 : 1)),
});

export const scenarios: Record<string, (c: Context) => Promise<void>> = {
  async 'catalogue fields, categories and coded refusals'(c) {
    const legumes = await c.category('legumineuses');
    const created = await c.run('create_product', {
      id: c.id('lentilles'),
      name: ' Lentilles ',
      barcode: '1234567890128',
      category_id: legumes,
      minimum: 2,
      target: 5,
      initial_quantity: 1,
    });
    expect(created.product_id).toBe(c.id('lentilles'));
    expect(created.changes?.products[0]).toMatchObject({
      name: 'Lentilles',
      category_id: legumes,
      quantity: 1,
      minimum: 2,
      target: 5,
      stock_version: 1,
    });
    expect(await c.refuse('create_product', { name: 'Doublon', barcode: '1234567890128' })).toEqual(
      { code: '23505', reason: 'barcode_taken' },
    );
    expect(await c.refuse('create_product', { name: 'Cible', target: 3 })).toEqual({
      code: '23514',
      reason: 'invalid_field',
    });
    expect(
      await c.refuse('create_product', { name: 'Ailleurs', category_id: crypto.randomUUID() }),
    ).toEqual({ code: 'P0002', reason: 'category_not_found' });
    expect(await c.refuse('create_product', { name: '   ' })).toEqual({
      code: '23514',
      reason: 'invalid_field',
    });
    expect(
      await c.refuse('update_product', { product_id: c.id('lentilles'), photo_path: 'x' }),
    ).toEqual({ code: '22023', reason: 'invalid_payload' });
    expect(await c.refuse('update_product', { product_id: c.id('lentilles'), target: 1 })).toEqual({
      code: '23514',
      reason: 'invalid_field',
    });
    const updated = await c.run('update_product', {
      product_id: c.id('lentilles'),
      minimum: null,
    });
    expect(updated.changes?.products[0]).toMatchObject({ minimum: null, target: null });
    expect(await c.refuse('nope', {})).toEqual({ code: '22023', reason: 'unknown_action' });
    expect(await c.refuse('stock', { product_id: c.id('lentilles'), delta: 1, extra: 1 })).toEqual({
      code: '22023',
      reason: 'invalid_payload',
    });
  },

  async 'stock bounds, receipts and idempotency'(c) {
    await c.run('create_product', { id: c.id('riz'), name: 'Riz', initial_quantity: 1 });
    const before = (await c.state()).reserve.revision;
    const moved = await c.run('stock', { product_id: c.id('riz'), delta: 2 }, 'move');
    expect(moved).toMatchObject({ revision: before + 1, stock: 3, stock_version: 2 });
    expect(moved.changes?.products.map((p) => p.id)).toEqual([c.id('riz')]);
    expect(await c.run('stock', { product_id: c.id('riz'), delta: 2 }, 'move')).toEqual(moved);
    expect(await c.stock('riz')).toBe(3);
    expect(await c.refuse('stock', { product_id: c.id('riz'), delta: 5 }, 'move')).toEqual({
      code: '22023',
      reason: 'idempotency_key_reused',
    });
    expect(await c.refuse('stock', { product_id: c.id('riz'), delta: -4 })).toEqual({
      code: '23514',
      reason: 'stock_insufficient',
    });
    expect(await c.refuse('stock', { product_id: c.id('riz'), delta: 9997 })).toEqual({
      code: '23514',
      reason: 'stock_limit',
    });
    expect(await c.refuse('stock', { product_id: c.id('riz'), delta: 0 })).toEqual({
      code: '22023',
      reason: 'invalid_quantity',
    });
    expect(await c.refuse('stock', { product_id: c.id('absent'), delta: 1 })).toEqual({
      code: 'P0002',
      reason: 'product_not_found',
    });
    expect((await c.state()).reserve.revision).toBe(before + 1);
  },

  async 'scan correction, undo and staleness'(c) {
    await c.run('create_product', { id: c.id('thon'), name: 'Thon', initial_quantity: 0 });
    const scan = await c.run('scan', { product_id: c.id('thon'), delta: 1 }, 'scan');
    expect(scan).toMatchObject({ scan_id: c.id('scan'), scan_version: 1, processed: 1, stock: 1 });
    const same = await c.run('adjust_scan', {
      scan_id: scan.scan_id,
      expected_version: 1,
      quantity: 1,
    });
    expect(same.revision, 'An unchanged correction writes nothing').toBe(scan.revision);
    const adjusted = await c.run('adjust_scan', {
      scan_id: scan.scan_id,
      expected_version: 1,
      quantity: 3,
    });
    expect(adjusted).toMatchObject({ scan_version: 2, processed: 3, stock: 3 });
    const undone = await c.run('undo_scan', { scan_id: scan.scan_id, expected_version: 2 });
    expect(undone).toMatchObject({ stock: 0, cancelled: true });
    expect(await c.refuse('undo_scan', { scan_id: scan.scan_id, expected_version: 3 })).toEqual({
      code: '40001',
      reason: 'scan_stale',
    });
    const again = await c.run('scan', { product_id: c.id('thon'), delta: 1 });
    await c.run('create_product', { name: 'Autre écriture' });
    expect(
      await c.refuse('adjust_scan', { scan_id: again.scan_id, expected_version: 1, quantity: 2 }),
    ).toEqual({ code: '40001', reason: 'scan_stale' });
    expect(
      await c.refuse('undo_scan', { scan_id: crypto.randomUUID(), expected_version: 1 }),
    ).toEqual({ code: '42501', reason: 'scan_forbidden' });
  },

  async 'computed list: marks follow the stock and clear at the threshold'(c) {
    await c.run('create_product', {
      id: c.id('lait'),
      name: 'Lait',
      minimum: 4,
      target: 6,
      initial_quantity: 1,
    });
    expect((await c.state()).shopping, 'The automatic part is never written').toEqual([]);
    const corrected = await c.run('mark_shopping', { product_id: c.id('lait'), quantity: 8 });
    expect(corrected.changes?.marks).toMatchObject([
      { product_id: c.id('lait'), quantity_offset: 3, checked: false, dismissed: false },
    ]);
    await c.run('scan', { product_id: c.id('lait'), delta: 1 });
    expect((await c.mark('lait'))?.quantity_offset).toBe(3);
    await c.run('mark_shopping', { product_id: c.id('lait'), checked: true });
    expect(await c.stock('lait'), 'Checking never touches stock').toBe(2);
    const recovered = await c.run('stock', { product_id: c.id('lait'), delta: 2 });
    expect(recovered.changes?.marks, 'Back at the threshold: no mark').toEqual([]);
    expect(await c.mark('lait')).toBeUndefined();
    expect(await c.refuse('mark_shopping', { product_id: c.id('lait'), checked: true })).toEqual({
      code: '40001',
      reason: 'not_in_alert',
    });
    await c.run('stock', { product_id: c.id('lait'), delta: -1 });
    await c.run('mark_shopping', { product_id: c.id('lait'), dismissed: true });
    await c.run('stock', { product_id: c.id('lait'), delta: -1 });
    expect((await c.mark('lait'))?.dismissed, 'Dismissed until the stock comes back').toBe(true);
    await c.run('add_shopping', { product_id: c.id('lait'), quantity: 2 });
    expect(await c.mark('lait')).toMatchObject({ dismissed: false, quantity_offset: -2 });
    expect((await c.state()).shopping, 'No second line for a product in alert').toEqual([]);
    await c.run('add_shopping', { product_id: c.id('lait'), quantity: 1 });
    expect((await c.mark('lait'))?.quantity_offset).toBe(-1);
    expect(await c.refuse('mark_shopping', { product_id: c.id('lait'), quantity: 0 })).toEqual({
      code: '22023',
      reason: 'invalid_quantity',
    });
    await c.run('update_product', { product_id: c.id('lait'), minimum: null });
    expect(await c.mark('lait'), 'No threshold, no mark').toBeUndefined();
  },

  async 'manual lines: linked line wins, free items keep their category'(c) {
    await c.run('create_product', { id: c.id('pates'), name: 'Pâtes', initial_quantity: 0 });
    const item = await c.run('add_shopping', { product_id: c.id('pates'), quantity: 2 });
    expect(item.changes?.shopping[0]).toMatchObject({ product_id: c.id('pates'), quantity: 2 });
    await c.run('update_product', { product_id: c.id('pates'), minimum: 3 });
    expect(await c.refuse('mark_shopping', { product_id: c.id('pates'), checked: true })).toEqual({
      code: '40001',
      reason: 'manual_line',
    });
    const more = await c.run('add_shopping', { product_id: c.id('pates'), quantity: 1 });
    expect(more.shopping_id).toBe(item.shopping_id);
    await c.run('scan', { product_id: c.id('pates'), delta: 2 });
    expect(
      (await c.state()).shopping.find((i) => i.id === item.shopping_id)?.quantity,
      'Scans never change manual shopping',
    ).toBe(3);
    const entretien = await c.category('entretien');
    const free = await c.run('add_shopping', {
      name: 'Éponges',
      quantity: 1,
      category_id: entretien,
    });
    expect(free.changes?.shopping[0]).toMatchObject({ category_id: entretien, product_id: null });
    expect(
      await c.refuse('add_shopping', {
        product_id: c.id('pates'),
        quantity: 1,
        category_id: entretien,
      }),
    ).toEqual({ code: '22023', reason: 'invalid_payload' });
    const deleted = await c.run('delete_product', { product_id: c.id('pates') });
    expect(deleted.changes?.removed.products).toEqual([c.id('pates')]);
    expect(deleted.changes?.shopping.map((i) => i.product_id)).toEqual([null]);
  },

  async 'clear checked, grouped deltas and put-away in one revision'(c) {
    await c.run('create_product', {
      id: c.id('cafe'),
      name: 'Café',
      minimum: 2,
      initial_quantity: 0,
    });
    await c.run('create_product', { id: c.id('sucre'), name: 'Sucre', initial_quantity: 1 });
    const sucre = await c.run('add_shopping', { product_id: c.id('sucre'), quantity: 4 });
    await c.run('mark_shopping', { product_id: c.id('cafe'), checked: true });
    await c.run('update_shopping', { shopping_id: sucre.shopping_id, checked: true });
    const free = await c.run('add_shopping', { name: 'Sel', quantity: 1 });
    await c.run('update_shopping', { shopping_id: free.shopping_id, checked: true });
    const start = (await c.state()).reserve.revision;
    expect(
      await c.refuse('stock_batch', {
        deltas: [
          { product_id: c.id('cafe'), delta: 1 },
          { product_id: c.id('sucre'), delta: -2 },
        ],
      }),
    ).toEqual({ code: '23514', reason: 'stock_insufficient' });
    expect(await c.stock('cafe'), 'A refused batch changes nothing').toBe(0);
    expect(
      await c.refuse('stock_batch', {
        deltas: [
          { product_id: c.id('cafe'), delta: 1 },
          { product_id: c.id('cafe'), delta: 1 },
        ],
      }),
    ).toEqual({ code: '22023', reason: 'invalid_payload' });
    const batch = await c.run('stock_batch', {
      deltas: [
        { product_id: c.id('cafe'), delta: 1 },
        { product_id: c.id('sucre'), delta: 1 },
      ],
    });
    expect(batch.revision).toBe(start + 1);
    expect(sorted(batch.changes!.products.map((p) => p.id))).toEqual(
      sorted([c.id('cafe'), c.id('sucre')]),
    );
    expect(
      await c.refuse('put_away', { entries: [{ product_id: c.id('cafe'), quantity: 0 }] }),
    ).toEqual({ code: '22023', reason: 'invalid_quantity' });
    // Fence (phase 4 review): a line put away must still exist and be checked.
    expect(await c.refuse('put_away', { items: [crypto.randomUUID()] })).toEqual({
      code: '40001',
      reason: 'list_changed',
    });
    const put = await c.run('put_away', {
      entries: [
        { product_id: c.id('cafe'), quantity: 3 },
        { product_id: c.id('sucre'), quantity: 4 },
      ],
      items: [sucre.shopping_id],
      marks: [c.id('cafe')],
    });
    expect(put.revision).toBe(start + 2);
    expect([await c.stock('cafe'), await c.stock('sucre')]).toEqual([4, 6]);
    expect(put.changes?.removed.shopping).toEqual([sucre.shopping_id]);
    expect(put.changes?.marks).toEqual([]);
    const cleared = await c.run('clear_checked', {});
    expect(cleared.changes?.removed.shopping).toEqual([free.shopping_id]);
    expect((await c.state()).shopping).toEqual([]);
  },

  async 'a receipt turns snapshot N into snapshot N+1; the revision alone matches'(c) {
    const fruits = await c.category('fruits-legumes');
    const writes: [string, (ids: Record<string, string>) => object][] = [
      ['create_product', () => ({ id: c.id('pomme'), name: 'Pomme', minimum: 3, target: 6 })],
      ['create_product', () => ({ id: c.id('poire'), name: 'Poire', initial_quantity: 4 })],
      ['mark_shopping', () => ({ product_id: c.id('pomme'), checked: true })],
      ['add_shopping', () => ({ name: 'Citrons', quantity: 2, category_id: fruits })],
      ['add_shopping', () => ({ product_id: c.id('poire'), quantity: 1 })],
      [
        'stock_batch',
        () => ({
          deltas: [
            { product_id: c.id('pomme'), delta: 3 },
            { product_id: c.id('poire'), delta: -1 },
          ],
        }),
      ],
      [
        'update_product',
        () => ({ product_id: c.id('poire'), name: 'Poires', category_id: fruits }),
      ],
      ['create_category', () => ({ id: c.id('bocaux'), name: 'Bocaux', icon: 'package' })],
      ['update_category', () => ({ category_id: c.id('bocaux'), name: 'Conserves maison' })],
      ['delete_category', () => ({ category_id: fruits, replacement_id: c.id('bocaux') })],
      ['delete_product', () => ({ product_id: c.id('poire') })],
      ['clear_checked', () => ({})],
      ['create_incomplete', () => ({ id: c.id('galette'), barcode: '3760123450010', quantity: 1 })],
      ['create_incomplete', () => ({ id: c.id('neuf'), barcode: '8076809513753', quantity: 2 })],
      ['merge_product', () => ({ product_id: c.id('neuf'), into_id: c.id('pomme') })],
      ['add_barcode', () => ({ product_id: c.id('pomme'), barcode: '5000000000001' })],
      ['set_member_name', () => ({ name: ' Léa ' })],
      ['remove_barcode', () => ({ product_id: c.id('pomme'), barcode: '8076809513753' })],
      ['update_product', () => ({ product_id: c.id('pomme'), minimum: 9, target: 9 })],
      ['mark_shopping', () => ({ product_id: c.id('pomme'), checked: true })],
      [
        'put_away',
        () => ({
          entries: [{ product_id: c.id('galette'), quantity: 1 }],
          unchecked_marks: [c.id('pomme')],
        }),
      ],
      [
        'complete_product',
        () => ({ product_id: c.id('galette'), name: 'Galettes', category_id: c.id('bocaux') }),
      ],
    ];
    for (const [action, payload] of writes) {
      const before = await c.state();
      const receipt = await c.run(action, payload({}));
      const after = await c.state();
      expect(patchable(before, receipt), action).toBe(true);
      expect(content(applyReceipt(before, receipt)), action).toEqual(content(after));
      expect(await c.revision(), action).toBe(after.reserve.revision);
    }
  },

  async 'products to complete: creation as a scan, undo removes, complete, merge'(c) {
    const created = await c.run(
      'create_incomplete',
      {
        id: c.id('galettes'),
        barcode: '3760123450010',
        name: ' Galettes de riz ',
        off_barcode: '3760123450010',
        quantity: 1,
      },
      'scan',
    );
    expect(created).toMatchObject({
      product_id: c.id('galettes'),
      scan_id: c.id('scan'),
      scan_version: 1,
      processed: 1,
      stock: 1,
    });
    expect(created.changes?.products[0]).toMatchObject({
      name: 'Galettes de riz',
      quantity: 1,
      stock_version: 2,
    });
    expect(created.changes?.products[0].incomplete_since).toBeTruthy();
    const adjusted = await c.run('adjust_scan', {
      scan_id: c.id('scan'),
      expected_version: 1,
      quantity: 3,
    });
    expect(adjusted).toMatchObject({ processed: 3, stock: 3, scan_version: 2 });
    const before = await c.state();
    const undone = await c.run('undo_scan', { scan_id: c.id('scan'), expected_version: 2 });
    expect(undone).toMatchObject({ processed: 0, stock: 0, cancelled: true, deleted: true });
    expect(undone.changes?.removed.products).toEqual([c.id('galettes')]);
    expect(applyReceipt(before, undone).products).toEqual((await c.state()).products);
    expect((await c.state()).products).toEqual([]);

    const nameless = await c.run('create_incomplete', {
      id: c.id('anonyme'),
      barcode: '3270190008217',
    });
    expect(nameless.scan_id).toBeUndefined();
    expect(nameless.changes?.products[0]).toMatchObject({ name: null, quantity: 0 });
    expect(await c.refuse('create_incomplete', { barcode: '3270190008217' })).toEqual({
      code: '23505',
      reason: 'barcode_taken',
    });
    expect(await c.refuse('create_incomplete', { name: 'Sans code' })).toEqual({
      code: '22023',
      reason: 'invalid_payload',
    });
    expect(await c.refuse('create_incomplete', { barcode: '5000000000001', quantity: -1 })).toEqual(
      { code: '22023', reason: 'invalid_quantity' },
    );
    expect(await c.refuse('create_product', { barcode: '5000000000001' })).toEqual({
      code: '23514',
      reason: 'invalid_field',
    });
    const line = await c.run('add_shopping', { product_id: c.id('anonyme'), quantity: 1 });
    expect(line.changes?.shopping[0].name).toBe('3270190008217');
    expect(line.changes?.shopping[0].created_by).toBeTruthy();
    expect(await c.refuse('complete_product', { product_id: c.id('anonyme') })).toEqual({
      code: '23514',
      reason: 'name_required',
    });
    const feculents = await c.category('feculents');
    const completed = await c.run('complete_product', {
      product_id: c.id('anonyme'),
      name: 'Riz rond',
      category_id: feculents,
      minimum: 2,
      target: 4,
    });
    expect(completed.changes?.products[0]).toMatchObject({
      name: 'Riz rond',
      incomplete_since: null,
      category_id: feculents,
      minimum: 2,
      target: 4,
    });
    expect(await c.refuse('update_product', { product_id: c.id('anonyme'), name: null })).toEqual({
      code: '23514',
      reason: 'invalid_field',
    });

    await c.run('create_product', {
      id: c.id('penne'),
      name: 'Penne',
      barcode: '8076802085738',
      initial_quantity: 1,
    });
    await c.run('create_incomplete', { id: c.id('neuf'), barcode: '8076809513753', quantity: 2 });
    expect(
      await c.refuse('merge_product', { product_id: c.id('penne'), into_id: c.id('anonyme') }),
    ).toEqual({ code: '22023', reason: 'product_complete' });
    const merged = await c.run('merge_product', {
      product_id: c.id('neuf'),
      into_id: c.id('penne'),
    });
    expect(merged).toMatchObject({ product_id: c.id('penne'), merged: c.id('neuf'), stock: 3 });
    expect(merged.changes?.removed.products).toEqual([c.id('neuf')]);
    // Phase 4: the chosen product keeps its code and gains the new one.
    expect(merged.changes?.products[0]).toMatchObject({
      barcode: '8076802085738',
      barcodes: ['8076809513753'],
      quantity: 3,
    });
  },

  async 'several barcodes per product: one code, one product, add and remove'(c) {
    await c.run('create_product', {
      id: c.id('penne'),
      name: 'Penne',
      barcode: '8076802085738',
      initial_quantity: 1,
    });
    await c.run('create_product', { id: c.id('thon'), name: 'Thon', barcode: '3263850000014' });
    const added = await c.run('add_barcode', {
      product_id: c.id('penne'),
      barcode: '8076809513753',
    });
    expect(added.changes?.products[0]).toMatchObject({ barcodes: ['8076809513753'] });
    const taken = { code: '23505', reason: 'barcode_taken' };
    expect(await c.refuse('create_product', { name: 'Doublon', barcode: '8076809513753' })).toEqual(
      taken,
    );
    expect(
      await c.refuse('update_product', { product_id: c.id('thon'), barcode: '8076809513753' }),
    ).toEqual(taken);
    expect(await c.refuse('create_incomplete', { barcode: '8076809513753', quantity: 1 })).toEqual(
      taken,
    );
    expect(
      await c.refuse('add_barcode', { product_id: c.id('thon'), barcode: '8076802085738' }),
    ).toEqual(taken);
    expect(
      await c.refuse('add_barcode', { product_id: c.id('penne'), barcode: '8076802085738' }),
    ).toEqual(taken);
    expect(await c.refuse('add_barcode', { product_id: c.id('penne'), barcode: '12' })).toEqual({
      code: '22023',
      reason: 'invalid_barcode',
    });
    expect(
      await c.refuse('remove_barcode', { product_id: c.id('thon'), barcode: '8076809513753' }),
    ).toEqual({ code: 'P0002', reason: 'barcode_not_found' });
    // Taking an own extra code as main code promotes it.
    const promoted = await c.run('update_product', {
      product_id: c.id('penne'),
      barcode: '8076809513753',
    });
    expect(promoted.changes?.products[0]).toMatchObject({ barcode: '8076809513753', barcodes: [] });
    await c.run('add_barcode', { product_id: c.id('penne'), barcode: '8076802085738' });
    // Removing the main code promotes the oldest extra code.
    const removed = await c.run('remove_barcode', {
      product_id: c.id('penne'),
      barcode: '8076809513753',
    });
    expect(removed.changes?.products[0]).toMatchObject({ barcode: '8076802085738', barcodes: [] });
    const freed = await c.run('create_incomplete', { barcode: '8076809513753' });
    expect(
      await c.refuse('remove_barcode', { product_id: freed.product_id!, barcode: '8076809513753' }),
    ).toEqual({ code: '23514', reason: 'invalid_field' });
  },

  async 'put away with « Pas trouvé »: one transaction, the lines not found stay unchecked'(c) {
    await c.run('create_product', {
      id: c.id('lait'),
      name: 'Lait',
      minimum: 4,
      target: 6,
      initial_quantity: 1,
    });
    await c.run('create_product', { id: c.id('cafe'), name: 'Café', minimum: 2 });
    await c.run('create_product', { id: c.id('penne'), name: 'Penne', initial_quantity: 3 });
    const line = await c.run('add_shopping', { product_id: c.id('penne'), quantity: 2 });
    const free = await c.run('add_shopping', { name: 'Citrons', quantity: 3 });
    await c.run('mark_shopping', { product_id: c.id('lait'), checked: true });
    await c.run('mark_shopping', { product_id: c.id('cafe'), checked: true, quantity: 3 });
    await c.run('update_shopping', { shopping_id: line.shopping_id, checked: true });
    await c.run('update_shopping', { shopping_id: free.shopping_id, checked: true });
    // Checking never moves stock.
    expect([await c.stock('lait'), await c.stock('cafe'), await c.stock('penne')]).toEqual([
      1, 0, 3,
    ]);
    expect(
      await c.refuse('put_away', {
        items: [free.shopping_id],
        unchecked_items: [free.shopping_id],
      }),
    ).toEqual({ code: '22023', reason: 'invalid_payload' });
    const start = (await c.revision())!;
    const payload = {
      entries: [
        { product_id: c.id('lait'), quantity: 5 },
        { product_id: c.id('penne'), quantity: 2 },
      ],
      items: [line.shopping_id, free.shopping_id],
      marks: [c.id('lait')],
      unchecked_marks: [c.id('cafe')],
    };
    const put = await c.run('put_away', payload, 'put');
    expect(put.revision).toBe(start + 1);
    expect([await c.stock('lait'), await c.stock('penne'), await c.stock('cafe')]).toEqual([
      6, 5, 0,
    ]);
    expect(await c.mark('cafe')).toMatchObject({ checked: false, quantity_offset: 1 });
    expect(await c.mark('lait')).toBeUndefined();
    expect((await c.state()).shopping).toEqual([]);
    expect(await c.run('put_away', payload, 'put')).toEqual(put);
    expect(await c.stock('lait')).toBe(6);
    // A refusal writes nothing.
    const again = await c.run('add_shopping', { name: 'Citrons', quantity: 3 });
    await c.run('update_shopping', { shopping_id: again.shopping_id, checked: true });
    await c.run('delete_shopping', { shopping_id: again.shopping_id });
    const before = await c.revision();
    expect(
      await c.refuse('put_away', {
        entries: [{ product_id: c.id('cafe'), quantity: 3 }],
        unchecked_items: [again.shopping_id],
      }),
    ).toEqual({ code: 'P0002', reason: 'shopping_not_found' });
    expect(await c.stock('cafe')).toBe(0);
    expect(await c.revision()).toBe(before);
    // The same automatic line put away twice: the second is refused, stock entered once.
    await c.run('mark_shopping', { product_id: c.id('cafe'), checked: true });
    const twice = { entries: [{ product_id: c.id('cafe'), quantity: 1 }], marks: [c.id('cafe')] };
    await c.run('put_away', twice);
    expect(await c.refuse('put_away', twice)).toEqual({ code: '40001', reason: 'list_changed' });
    expect(await c.stock('cafe')).toBe(1);
  },

  async 'members write their own first name; receipts carry the member rows'(c) {
    const named = await c.run('set_member_name', { name: '  Léa ' });
    expect(named.changes?.members?.some((m) => m.display_name === 'Léa')).toBe(true);
    expect((await c.state()).members.some((m) => m.display_name === 'Léa')).toBe(true);
    expect(await c.refuse('set_member_name', { name: 'x'.repeat(41) })).toEqual({
      code: '23514',
      reason: 'invalid_field',
    });
    expect(await c.refuse('set_member_name', {})).toEqual({
      code: '22023',
      reason: 'invalid_payload',
    });
    const removed = await c.run('set_member_name', { name: ' ' });
    expect(removed.changes?.members?.every((m) => !m.display_name)).toBe(true);
  },

  async 'an expired request is refused, never applied a second time'(c) {
    await c.run('create_product', { id: c.id('sel'), name: 'Sel', initial_quantity: 1 });
    const first = await c.run(
      'stock_batch',
      { deltas: [{ product_id: c.id('sel'), delta: 2 }] },
      'tap',
    );
    expect(
      await c.run('stock_batch', { deltas: [{ product_id: c.id('sel'), delta: 2 }] }, 'tap'),
    ).toEqual(first);
    await c.expire('tap');
    expect(
      await c.refuse('stock_batch', { deltas: [{ product_id: c.id('sel'), delta: 2 }] }, 'tap'),
    ).toEqual({ code: '22023', reason: 'request_expired' });
    expect(await c.stock('sel')).toBe(3);
    expect(await c.revision()).toBe(first.revision);
  },

  async 'categories: create, rename, reorder and delete with replacement'(c) {
    const initial = (await c.state()).categories;
    expect(initial.map((x) => x.key)).toEqual([
      'fruits-legumes',
      'cremerie',
      'viandes-poissons',
      'surgeles',
      'pain',
      'feculents',
      'legumineuses',
      'conserves',
      'sauces',
      'epices',
      'petit-dejeuner',
      'patisserie',
      'sucre',
      'aperitif',
      'boissons',
      'alcools',
      'hygiene',
      'entretien',
    ]);
    const created = await c.run('create_category', { name: 'Animaux', icon: 'paw-print' });
    expect(created.changes?.categories?.[0]).toMatchObject({
      name: 'Animaux',
      key: null,
      sort_order: 18,
    });
    expect(await c.refuse('create_category', { name: 'ANIMAUX' })).toEqual({
      code: '23505',
      reason: 'category_name_taken',
    });
    const boissons = await c.category('boissons');
    await c.run('update_category', { category_id: boissons, name: 'Boissons fraîches' });
    await c.run('update_category', { category_id: boissons, name: null });
    expect((await c.state()).categories.find((x) => x.id === boissons)?.name).toBeNull();
    expect(
      await c.refuse('update_category', { category_id: created.category_id, name: null }),
    ).toEqual({ code: '23514', reason: 'invalid_field' });
    expect(await c.refuse('reorder_categories', { order: [boissons] })).toEqual({
      code: '22023',
      reason: 'invalid_order',
    });
    const reversed = [...(await c.state()).categories].reverse().map((x) => x.id);
    const reordered = await c.run('reorder_categories', { order: reversed });
    expect(reordered.changes?.categories?.map((x) => x.id)).toEqual(reversed);
    const conserves = await c.category('conserves');
    await c.run('create_product', { id: c.id('pois'), name: 'Pois', category_id: conserves });
    const deleted = await c.run('delete_category', {
      category_id: conserves,
      replacement_id: created.category_id,
    });
    expect(deleted.changes?.removed.categories).toEqual([conserves]);
    expect(deleted.changes?.products[0]).toMatchObject({
      id: c.id('pois'),
      category_id: created.category_id,
    });
    expect((await c.state()).categories.map((x) => x.sort_order)).toEqual(
      Array.from({ length: 18 }, (_, i) => i),
    );
  },
};
