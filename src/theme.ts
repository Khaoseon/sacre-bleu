import { useEffect, useState } from 'react';

/**
 * Two palettes of the "Chaleureux" mood (src/ui/tokens.css). Light or dark always follows
 * the phone (prefers-color-scheme); only the palette is a device preference.
 */
export const PALETTES = [
  ['terracotta', 'Terracotta', 'Crème, terracotta et sauge.'],
  ['bleu', 'Bleu', 'Le bleu marine et l’orange du logo.'],
] as const;
export type Palette = (typeof PALETTES)[number][0];
export const PALETTE_KEY = 'app-reserve.palette.v1';
/** The three named themes of before phase 3b: no longer read. */
export const LEGACY_THEME_KEY = 'app-reserve.theme.v1';
/** Status bar colour (theme-color) of each palette, per scheme: the --bg token. */
export const PALETTE_COLORS: Record<Palette, { light: string; dark: string }> = {
  terracotta: { light: '#fbf6ee', dark: '#1f1813' },
  bleu: { light: '#f7f4ee', dark: '#0f1928' },
};
export function isPalette(value: unknown): value is Palette {
  return PALETTES.some(([palette]) => palette === value);
}
export function readPalette(storage: () => Pick<Storage, 'getItem'> = () => localStorage): Palette {
  try {
    const saved = storage().getItem(PALETTE_KEY);
    return isPalette(saved) ? saved : 'terracotta';
  } catch {
    const early = document.documentElement.dataset.palette;
    return isPalette(early) ? early : 'terracotta';
  }
}
export function applyPalette(palette: Palette, doc: Document = document) {
  const root = doc.documentElement;
  if (palette === 'terracotta') delete root.dataset.palette;
  else root.dataset.palette = palette;
  for (const scheme of ['light', 'dark'] as const)
    doc
      .querySelector(`meta[name="theme-color"][media*="${scheme}"]`)
      ?.setAttribute('content', PALETTE_COLORS[palette][scheme]);
}
/** The appearance controller passed to settings screens. */
export function useThemePreference() {
  const [preference, setPreference] = useState(readPalette);
  const [error, setError] = useState('');
  useEffect(() => {
    applyPalette(preference);
    const sync = (event: StorageEvent) => {
      if (event.key !== PALETTE_KEY && event.key !== null) return;
      const saved = readPalette();
      applyPalette(saved);
      setPreference(saved);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [preference]);
  function chooseTheme(next: Palette) {
    try {
      localStorage.setItem(PALETTE_KEY, next);
      setError('');
    } catch {
      setError(
        'Impossible de mémoriser le thème dans ce navigateur. La préférence n’a pas été modifiée.',
      );
      return;
    }
    applyPalette(next);
    setPreference(next);
  }
  return { preference, chooseTheme, error };
}
