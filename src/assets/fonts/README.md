# Production typefaces

Fraunces 400 and Manrope 400/600 are lossless WOFF2 conversions of the upstream static TTF files (FontTools 4.63.0, Brotli 1.2.0). Original names, glyph repertoire, font tables and weights are retained; no subset or synthetic weight is introduced. Copyright and SIL OFL 1.1 notices are redistributed unchanged in [public/fonts](../../../public/fonts).

The CSS declares only actual weights (Manrope 400/600, Fraunces 400) with `font-display: swap` and local fallbacks. Fonts are hashed by Vite and precached by the app-shell rule; there is no remote font request.
