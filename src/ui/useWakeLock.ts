import { useEffect, useState } from 'react';

/** Mode magasin: the preference is per device. */
export const STORE_MODE_KEY = 'app-reserve.store-mode.v1';
export function readStoreMode(storage: () => Pick<Storage, 'getItem'> = () => localStorage) {
  try {
    return storage().getItem(STORE_MODE_KEY) === 'on';
  } catch {
    return false;
  }
}
export function writeStoreMode(
  on: boolean,
  storage: () => Pick<Storage, 'setItem'> = () => localStorage,
) {
  try {
    storage().setItem(STORE_MODE_KEY, on ? 'on' : 'off');
  } catch {
    /* The mode still applies for this visit. */
  }
}

export type WakeLockState = 'off' | 'on' | 'unsupported' | 'refused';

/**
 * Keeps the screen on while `wanted` (the shopping list is shown in store mode). The browser
 * releases the lock when the page is hidden; it is requested again when the page comes back.
 */
export function useWakeLock(wanted: boolean): WakeLockState {
  const [state, setState] = useState<WakeLockState>('off');
  useEffect(() => {
    if (!wanted) {
      setState('off');
      return;
    }
    const api = typeof navigator !== 'undefined' ? navigator.wakeLock : undefined;
    if (!api) {
      setState('unsupported');
      return;
    }
    let sentinel: WakeLockSentinel | null = null;
    let disposed = false;
    const request = async () => {
      if (disposed || document.visibilityState !== 'visible' || (sentinel && !sentinel.released))
        return;
      try {
        const next = await api.request('screen');
        if (disposed) {
          void next.release();
          return;
        }
        sentinel = next;
        setState('on');
        next.addEventListener('release', () => {
          if (!disposed && sentinel === next) setState(document.hidden ? 'on' : 'off');
        });
      } catch {
        // Battery saver, a page not visible or a refusal: the list stays usable.
        if (!disposed) setState('refused');
      }
    };
    const visible = () => {
      if (document.visibilityState === 'visible') void request();
    };
    void request();
    document.addEventListener('visibilitychange', visible);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', visible);
      void sentinel?.release().catch(() => {});
      sentinel = null;
    };
  }, [wanted]);
  return state;
}
