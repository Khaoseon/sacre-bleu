// Mounts the real App on the in-memory reserve. Synthetic data only.
import { createRoot } from 'react-dom/client';
import { useSyncExternalStore } from 'react';
import App from '../../src/App';
import { useThemePreference } from '../../src/theme';
import type { ProductProvider } from '../../src/productInfo';
import type { State } from '../../src/model';
import { memoryReserve } from './memory-backend';

export async function mountFixtureApp(
  state: State,
  options: { productProvider?: ProductProvider; fixedTheme?: boolean } = {},
) {
  const fixture = memoryReserve(state);
  window.fixture = fixture;
  await fixture.store.refresh();
  function Harness() {
    const preference = useThemePreference();
    const theme = options.fixedTheme
      ? { preference: 'terracotta' as const, chooseTheme: () => {}, error: '' }
      : preference;
    const view = useSyncExternalStore(fixture.store.subscribe, fixture.store.getSnapshot);
    return (
      <App
        theme={theme}
        shared={{ store: fixture.store, view }}
        productProvider={options.productProvider}
      />
    );
  }
  createRoot(document.getElementById('root')!).render(<Harness />);
  return fixture;
}
