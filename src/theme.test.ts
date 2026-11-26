import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { applyPalette, PALETTE_COLORS, PALETTE_KEY, PALETTES, readPalette } from './theme';

let values: Map<string, string>;
const metas = () => {
  const light = { content: '', setAttribute: vi.fn() };
  const dark = { content: '', setAttribute: vi.fn() };
  return { light, dark };
};
function fakeDocument() {
  const tags = metas();
  return {
    tags,
    documentElement: { dataset: {} as Record<string, string> },
    querySelector: (selector: string) => (selector.includes('dark') ? tags.dark : tags.light),
  };
}
beforeEach(() => {
  values = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
  });
});
afterEach(() => vi.unstubAllGlobals());
const bootstrap = readFileSync('public/theme-init.js', 'utf8');

describe('palettes', () => {
  it('offers Terracotta (default) and Bleu only', () => {
    expect(PALETTES.map(([id]) => id)).toEqual(['terracotta', 'bleu']);
    expect(readPalette()).toBe('terracotta');
  });
  it.each([
    ['bleu', 'bleu'],
    ['terracotta', 'terracotta'],
    ['maison-night', 'terracotta'],
    ['', 'terracotta'],
    [null, 'terracotta'],
  ] as const)('reads %s as %s, like the pre-paint script', (saved, expected) => {
    if (saved !== null) values.set(PALETTE_KEY, saved);
    expect(readPalette()).toBe(expected);
    const doc = fakeDocument();
    runInNewContext(bootstrap, { localStorage, document: doc });
    expect(doc.documentElement.dataset.palette ?? 'terracotta').toBe(expected);
    expect(doc.tags.light.setAttribute).toHaveBeenCalledWith(
      'content',
      PALETTE_COLORS[expected].light,
    );
    expect(doc.tags.dark.setAttribute).toHaveBeenCalledWith(
      'content',
      PALETTE_COLORS[expected].dark,
    );
  });
  it('applies the palette and both status bar colours', () => {
    const doc = fakeDocument();
    applyPalette('bleu', doc as unknown as Document);
    expect(doc.documentElement.dataset.palette).toBe('bleu');
    applyPalette('terracotta', doc as unknown as Document);
    expect(doc.documentElement.dataset.palette).toBeUndefined();
    expect(doc.tags.dark.setAttribute).toHaveBeenLastCalledWith('content', '#1f1813');
  });
  it('falls back to the pre-paint choice when storage is blocked', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    vi.stubGlobal('document', { documentElement: { dataset: { palette: 'bleu' } } });
    expect(readPalette()).toBe('bleu');
  });
});

// Every role pair the components use, in both palettes and both schemes, read from the CSS.
const css = readFileSync('src/ui/tokens.css', 'utf8');
function block(selector: string, inDark: boolean) {
  const source = inDark ? css.slice(css.indexOf('@media (prefers-color-scheme: dark)')) : css;
  const start = source.indexOf(selector + ' {');
  const body = source.slice(start, source.indexOf('}', start));
  return Object.fromEntries(
    [...body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]),
  );
}
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const pairs = [
  ['ink', 'bg'],
  ['ink', 'surface'],
  ['ink', 'surface-2'],
  ['muted', 'bg'],
  ['muted', 'surface'],
  ['muted', 'surface-2'],
  ['muted', 'wait-soft'],
  ['accent', 'bg'],
  ['accent', 'surface'],
  ['on-accent', 'accent'],
  ['on-add', 'add'],
  ['on-remove', 'remove'],
  ['on-wait', 'wait'],
  ['add', 'surface'],
  ['remove', 'surface'],
  ['ink', 'add-soft'],
  ['ink', 'remove-soft'],
  ['ink', 'wait-soft'],
] as const;
describe.each([
  ['Terracotta clair', ':root', false],
  ['Bleu clair', ":root[data-palette='bleu']", false],
  ['Terracotta sombre', ':root', true],
  ['Bleu sombre', ":root[data-palette='bleu']", true],
] as const)('%s', (_name, selector, dark) => {
  const base = { ...block(':root', false), ...(dark ? block(':root', true) : {}) };
  const tokens = selector === ':root' ? base : { ...base, ...block(selector, dark) };
  it.each(pairs)('%s on %s is at least 4.5:1', (text, background) => {
    expect(ratio(tokens[text], tokens[background])).toBeGreaterThanOrEqual(4.5);
  });
});
