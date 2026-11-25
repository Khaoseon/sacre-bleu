import { sampleState } from '../../src/testing/sampleState';
import { mountFixtureApp } from './fixture-app';
import '../../src/style.css';

// Synthetic, disposable local test state; no service or private data.
const state = sampleState();
state.products.push({
  id: 'off-cola',
  name: 'Coca-Cola Original',
  brand: 'Coca-Cola',
  barcode: '5449000000996',
  quantity: 2,
  size: 330,
  unit: 'ml',
  category: 'Autres',
  updatedAt: '2026-10-30T12:00:00Z',
  external: {
    provider: 'open-food-facts',
    barcode: '5449000000996',
    imageUrl: 'https://images.openfoodfacts.org/images/products/5449000000996.jpg',
  },
});

if (new URLSearchParams(location.search).has('mixed')) {
  state.products.push({
    id: 'off-spread',
    name: 'Crème de noisettes et cacao',
    brand: 'Nutella',
    barcode: '3017620422003',
    quantity: 4,
    size: 400,
    unit: 'g',
    category: 'Épicerie',
    updatedAt: '2026-10-30T12:00:00Z',
    external: {
      provider: 'open-food-facts',
      barcode: '3017620422003',
      imageUrl: 'https://images.openfoodfacts.org/images/products/3017620422003.jpg',
    },
  });
}
await mountFixtureApp(state);
