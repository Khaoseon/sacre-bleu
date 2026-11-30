import { describe, expect, it } from 'vitest';
import { sampleState } from './testing/sampleState';
import {
  autoLineId,
  deltaToReach,
  findByCode,
  findProductByBarcode,
  initial,
  putAwayPlan,
  saveProduct,
  shoppingGroups,
  shoppingLines,
  stockGroups,
  stockLevel,
  type Product,
  type ShoppingItem,
  type State,
} from './model';

const withCodes = (): State => {
  const state = sampleState();
  return {
    ...state,
    products: state.products.map((p) =>
      p.id === 'pates' ? { ...p, barcodes: ['8076809513753', '076808002108'] } : p,
    ),
  };
};

describe('Plusieurs codes-barres par produit', () => {
  it('reconnaît le code principal et chaque code supplémentaire', () => {
    const { products } = withCodes();
    expect(findByCode(products, '8076802085738')?.id).toBe('pates');
    expect(findByCode(products, '8076809513753')?.id).toBe('pates');
    // UPC-A and its EAN-13 form are the same code.
    expect(findByCode(products, '0076808002108')?.id).toBe('pates');
    expect(findProductByBarcode(products, '8076809513753')?.id).toBe('pates');
    expect(findByCode(products, '4000000000000')).toBeUndefined();
  });
  it('refuse pour un autre produit un code déjà pris, principal ou supplémentaire', () => {
    const state = withCodes();
    const riz = state.products.find((p) => p.id === 'riz')!;
    expect(() => saveProduct(state, { ...riz, barcode: '8076809513753' })).toThrow('appartient');
    expect(() => saveProduct(state, { ...riz, barcode: '8076802085738' })).toThrow('appartient');
  });
  it('cherche aussi par code supplémentaire dans le stock', () => {
    const groups = stockGroups(withCodes(), { query: '8076809513753' });
    expect(groups.flatMap((g) => g.items.map((p) => p.id))).toEqual(['pates']);
  });
});

describe('Stock groupé par catégorie', () => {
  it('suit l’ordre de la réserve, « Sans catégorie » en dernier, épuisés en bas du groupe', () => {
    const state = sampleState();
    const loose: Product = { id: 'sel', name: 'Sel', quantity: 1, updatedAt: '' };
    const empty: Product = {
      ...state.products.find((p) => p.id === 'pates')!,
      id: 'farfalle',
      name: 'Farfalle',
      quantity: 0,
    };
    const groups = stockGroups({ products: [...state.products, loose, empty] });
    const keys = groups.map((g) => g.category?.key ?? null);
    expect(keys.at(-1)).toBeNull();
    const orders = groups.filter((g) => g.category).map((g) => g.category!.sortOrder);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    const feculents = groups.find((g) => g.category?.key === 'feculents')!;
    expect(feculents.items.map((p) => p.id)).toEqual(['pates', 'riz', 'farfalle']);
  });
  it('filtre « Sous le seuil », ignore les accents et laisse les produits à compléter à part', () => {
    const state = sampleState();
    const incomplete: Product = {
      id: 'x',
      name: '',
      barcode: '3270190008217',
      incompleteSince: '2026-11-29T10:00:00.000Z',
      quantity: 1,
      updatedAt: '',
    };
    const all = { products: [...state.products, incomplete] };
    const low = stockGroups(all, { lowOnly: true }).flatMap((g) => g.items.map((p) => p.id));
    expect(low.sort()).toEqual(['pois', 'riz', 'thon']);
    expect(stockGroups(all, { query: 'PELEES' }).flatMap((g) => g.items.map((p) => p.id))).toEqual([
      'tomates',
    ]);
    expect(stockGroups(all).some((g) => g.items.some((p) => p.id === 'x'))).toBe(false);
  });
  it('situe le stock par rapport au seuil et à la cible', () => {
    expect(stockLevel({ quantity: 3 })).toEqual({ state: 'untracked', ratio: 0 });
    expect(stockLevel({ quantity: 1, minimum: 3, target: 6 })).toEqual({
      state: 'low',
      ratio: 1 / 6,
    });
    expect(stockLevel({ quantity: 9, minimum: 3 })).toEqual({ state: 'ok', ratio: 1 });
    expect(stockLevel({ quantity: 0, minimum: 0 }).state).toBe('ok');
  });
});

describe('Fixer à N', () => {
  it('donne le delta qui amène la valeur confirmée et en attente à N', () => {
    expect(deltaToReach(3, 0, 7)).toBe(4);
    expect(deltaToReach(3, 2, 1)).toBe(-4);
    expect(deltaToReach(3, 2, 5)).toBe(0);
  });
  it('refuse une quantité négative, décimale ou trop grande', () => {
    expect(() => deltaToReach(3, 0, -1)).toThrow();
    expect(() => deltaToReach(3, 0, 1.5)).toThrow();
    expect(() => deltaToReach(3, 0, 10000)).toThrow();
  });
});

describe('Liste de courses groupée', () => {
  it('groupe par catégorie du produit (ou de l’article libre), cochées en bas du groupe', () => {
    const state = sampleState();
    const conserves = state.categories.find((c) => c.key === 'conserves')!;
    const items: ShoppingItem[] = [
      { id: 'a', name: 'Bocaux', quantity: 2, checked: false, category: conserves },
      { id: 'b', name: 'Tomates', quantity: 1, checked: true, productId: 'tomates' },
      { id: 'c', name: 'Allumettes', quantity: 1, checked: false },
    ];
    const lines = shoppingLines(state.products, [], items);
    const groups = shoppingGroups({ products: state.products, shopping: lines });
    const conservesGroup = groups.find((g) => g.category?.key === 'conserves')!;
    expect(conservesGroup.items.map((i) => i.id)).toEqual(['a', autoLineId('thon'), 'b']);
    expect(groups.at(-1)?.category).toBeUndefined();
    expect(groups.at(-1)?.items.map((i) => i.id)).toEqual(['c']);
    // Automatic lines: riz (feculents) and pois (legumineuses), under their categories.
    expect(groups.find((g) => g.category?.key === 'feculents')?.items[0].id).toBe(
      autoLineId('riz'),
    );
  });
  it('prend l’initiale du prénom de l’auteur', () => {
    expect(initial(' léa')).toBe('L');
    expect(initial('Émile')).toBe('É');
    expect(initial('  ')).toBe('');
    expect(initial(null)).toBe('');
  });
});

describe('Ranger les courses', () => {
  const state = (): State => {
    const base = sampleState();
    const items: ShoppingItem[] = [
      { id: 'm1', name: 'Penne', quantity: 2, checked: true, productId: 'pates' },
      { id: 'm2', name: 'Penne', quantity: 1, checked: true, productId: 'pates' },
      { id: 'free', name: 'Citrons', quantity: 3, checked: true },
      { id: 'later', name: 'Sel', quantity: 1, checked: false },
    ];
    const marks = [
      { productId: 'riz', checked: true, dismissed: false, offset: 0 },
      { productId: 'pois', checked: true, dismissed: false, offset: 0 },
    ];
    return { ...base, marks, shopping: shoppingLines(base.products, marks, items) };
  };
  it('construit une seule demande : entrées par produit, lignes rangées, lignes pas trouvées', () => {
    const plan = putAwayPlan(state(), {
      [autoLineId('pois')]: { quantity: 2, found: false },
      [autoLineId('riz')]: { quantity: 4, found: true },
    });
    expect(plan).toEqual({
      // The two checked Penne lines become one entry (one per product, as the server wants).
      entries: [
        { product_id: 'pates', quantity: 3 },
        { product_id: 'riz', quantity: 4 },
      ],
      items: ['m1', 'm2', 'free'],
      marks: ['riz'],
      unchecked_items: [],
      unchecked_marks: ['pois'],
    });
  });
  it('ne touche pas aux lignes non cochées et garde un article libre pas trouvé', () => {
    const plan = putAwayPlan(state(), { free: { quantity: 3, found: false } });
    expect(plan.items).not.toContain('later');
    expect(plan.unchecked_items).toEqual(['free']);
  });
  it('refuse une quantité nulle, négative ou décimale', () => {
    expect(() => putAwayPlan(state(), { m1: { quantity: 0, found: true } })).toThrow();
    expect(() => putAwayPlan(state(), { m1: { quantity: 1.5, found: true } })).toThrow();
    expect(() => putAwayPlan(state(), { m1: { quantity: 9999, found: true } })).toThrow();
  });
});
