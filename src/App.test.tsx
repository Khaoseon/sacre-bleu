import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import App from './App';
import { SharedPantryStore } from './backend/store';
import { BackendError } from './backend/errors';
import type { MutationReceipt, ReserveBackend, ReserveSnapshot } from './backend/contracts';

const initial: ReserveSnapshot = {
  reserve: { id: 'r', name: 'Recette', owner_id: 'u', revision: 1, created_at: '', updated_at: '' },
  members: [],
  categories: [],
  marks: [],
  products: [],
  shopping: [],
};

async function setup() {
  const execute = vi.fn<ReserveBackend['execute']>();
  const getSnapshot = vi.fn<ReserveBackend['getSnapshot']>().mockResolvedValue(initial);
  const journal = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const store = new SharedPantryStore(
    { execute, getSnapshot } as unknown as ReserveBackend,
    'u',
    'r',
    journal,
    () => true,
  );
  await store.refresh();
  const render = () =>
    renderToStaticMarkup(
      <App
        theme={{ preference: 'terracotta' as const, chooseTheme: () => {}, error: '' }}
        shared={{ store, view: store.getSnapshot() }}
      />,
    );
  return { store, execute, getSnapshot, render };
}

describe('one status pill, nothing when all is well', () => {
  it('shows nothing while ready, nor during a quick write, and never a success before the receipt', async () => {
    const f = await setup();
    let receipt!: (value: MutationReceipt) => void;
    f.execute.mockImplementationOnce(() => new Promise((resolve) => (receipt = resolve)));
    expect(f.render()).not.toContain('class="pill"');
    const saving = f.store.scanProduct('p', 1);
    const during = f.render();
    expect(during).not.toContain('class="pill"');
    expect(during).not.toContain('Un exemplaire ajouté');
    expect(during).not.toContain('Synchronisé');
    // No global lock: the app stays usable while one intention is on the network.
    expect(f.store.writable).toBe(true);
    f.getSnapshot.mockResolvedValue({ ...initial, reserve: { ...initial.reserve, revision: 2 } });
    receipt({ revision: 2 });
    await saving;
    expect(f.render()).not.toContain('class="pill"');
    expect(f.store.getSnapshot().completed).toBe(1);
  });
  it('an uncertain write shows « 1 à vérifier » and blocks a second action', async () => {
    const f = await setup();
    f.execute.mockRejectedValueOnce(
      new BackendError(
        'Réponse interrompue. Reprenez la demande pour vérifier son résultat sans la doubler.',
        'uncertain',
      ),
    );
    await f.store.scanProduct('p', 1);
    const html = f.render();
    expect(html).toContain('data-kind="uncertain"');
    expect(html).toContain('1 à vérifier');
    expect(await f.store.addShopping('Sel', 1)).toBe(false);
    expect(f.execute).toHaveBeenCalledOnce();
    expect(f.store.getSnapshot().completed).toBe(0);
  });
  it('offline: a read-only pill, no permanent sync date', async () => {
    const f = await setup();
    const view = { ...f.store.getSnapshot(), status: 'offline' as const };
    const html = renderToStaticMarkup(
      <App
        theme={{ preference: 'terracotta' as const, chooseTheme: () => {}, error: '' }}
        shared={{ store: f.store, view }}
      />,
    );
    expect(html).toContain('data-kind="offline"');
    expect(html).toContain('Hors ligne · consultation');
    expect(html).not.toContain('Dernière synchronisation :');
  });
});
