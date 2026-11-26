import { sampleState } from '../../src/testing/sampleState';
import type { FixtureControls } from './memory-backend';
import { mountFixtureApp } from './fixture-app';
import '../../src/ui/app.css';

// Entirely synthetic in-memory transport. Never initializes a Supabase client.
const state = sampleState();
// These suites exercise manual shopping rows (swipe, removal, undo): no product in alert,
// so no automatic line joins the list (see model.shoppingLines).
for (const product of state.products) delete product.minimum;
if (new URLSearchParams(location.search).has('visual')) {
  state.products[0].name =
    'Penne rigate au blé complet, fabrication traditionnelle et sélection du garde-manger';
  state.products[0].quantity = 9999;
}
declare global {
  interface Window {
    polish: FixtureControls;
  }
}
window.polish = await mountFixtureApp(state);
