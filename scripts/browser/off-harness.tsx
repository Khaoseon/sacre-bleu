import { mountFixtureApp } from './fixture-app';
import type { State } from '../../src/model';
import { parseOffProduct, type ProductProvider } from '../../src/productInfo';
import '../../src/ui/app.css';
import '../../src/theme.css';
declare global {
  interface Window {
    calls: string[];
    finishLookup: (mode?: 'found' | 'missing') => void;
  }
}
const state: State = {
  version: 1,
  revision: 0,
  sort: 'name',
  categories: [],
  products: [
    {
      id: 'known',
      name: 'Mon produit personnel',
      barcode: '4006381333931',
      quantity: 2,
      updatedAt: new Date().toISOString(),
    },
  ],
  shopping: [
    { id: 'shop', productId: 'known', name: 'Mon produit personnel', quantity: 5, checked: false },
  ],
};
window.calls = [];
const provider: ProductProvider = {
  lookup: (barcode) =>
    new Promise((resolve) => {
      window.calls.push(barcode);
      window.finishLookup = (mode = 'found') =>
        resolve(
          mode === 'found'
            ? parseOffProduct(
                {
                  status: 'success',
                  product: {
                    code: barcode,
                    product_name_fr: 'Nom proposé',
                    brands: 'Marque proposée',
                    quantity: '6 × 125 g',
                    image_front_url:
                      'https://images.openfoodfacts.org/images/products/301/762/042/2003/front_fr.1.400.jpg',
                  },
                },
                barcode,
              )
            : { status: mode },
        );
    }),
};
await mountFixtureApp(state, { productProvider: provider, fixedTheme: true });
