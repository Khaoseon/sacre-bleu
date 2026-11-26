// Blocking head script: applies the palette before the first paint (aligned with
// src/theme.ts, parity tested). Light or dark follows the phone through CSS.
(() => {
  let palette = 'terracotta';
  try {
    if (localStorage.getItem('app-reserve.palette.v1') === 'bleu') palette = 'bleu';
  } catch {
    /* Storage is optional. */
  }
  if (palette === 'bleu') document.documentElement.dataset.palette = 'bleu';
  const colors = {
    terracotta: { light: '#fbf6ee', dark: '#1f1813' },
    bleu: { light: '#f7f4ee', dark: '#0f1928' },
  }[palette];
  for (const scheme of ['light', 'dark'])
    document
      .querySelector('meta[name="theme-color"][media*="' + scheme + '"]')
      ?.setAttribute('content', colors[scheme]);
})();
