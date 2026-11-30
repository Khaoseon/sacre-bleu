import { useEffect, useSyncExternalStore } from 'react';
import { POLL_INTERVAL_MS, type SharedPantryStore } from './store';
/**
 * One full read at mount, then light polling of the revision while the page is visible:
 * the snapshot is downloaded only when the revision moved (store.poll).
 */
export function usePantry(store: SharedPantryStore) {
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot);
  useEffect(() => {
    const poll = () => {
      if (document.visibilityState === 'visible') void store.poll();
    };
    const offline = () => store.offline();
    void store.refresh();
    const timer = window.setInterval(poll, POLL_INTERVAL_MS);
    window.addEventListener('focus', poll);
    window.addEventListener('online', poll);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', poll);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', poll);
      window.removeEventListener('online', poll);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [store]);
  return view;
}
