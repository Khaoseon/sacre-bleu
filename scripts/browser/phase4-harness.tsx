import { sampleState } from '../../src/testing/sampleState';
import { mountFixtureApp } from './fixture-app';
import '../../src/ui/app.css';

// Phase 4 acceptance fixture: synthetic household, two members with first names, manual
// lines from each of them, products in alert (automatic lines). No service, no real data.
const state = sampleState();
const category = (key: string) => state.categories.find((c) => c.key === key);
state.shopping.push(
  {
    id: '00000000-0000-4000-8000-0000000000a1',
    name: 'Papier toilette',
    quantity: 2,
    checked: false,
    category: category('hygiene'),
    createdBy: 'tester',
  },
  {
    id: '00000000-0000-4000-8000-0000000000a2',
    name: 'Citrons',
    quantity: 3,
    checked: false,
    createdBy: 'sam',
  },
  {
    id: '00000000-0000-4000-8000-0000000000a3',
    productId: 'tomates',
    name: 'Tomates pelées',
    quantity: 2,
    checked: false,
    createdBy: 'sam',
  },
);
await mountFixtureApp(state, {
  members: [
    { user_id: 'tester', display_name: 'Léa' },
    { user_id: 'sam', display_name: 'Sam' },
  ],
});
