# Production typefaces

Fraunces 400 and Manrope 400/600 are lossless WOFF2 conversions of the upstream static TTF files (FontTools 4.63.0, Brotli 1.2.0). Original names, glyph repertoire, font tables and weights are retained; no subset or synthetic weight is introduced. Copyright and SIL OFL 1.1 notices are redistributed unchanged in [public/fonts](../../../public/fonts).

The CSS declares only actual weights with `font-display: swap` and local fallbacks. Fonts are hashed by Vite and precached by the app-shell rule; there is no remote font request.

Manrope 700 (phase 3b, owner's request) is `fonts/webfonts/Manrope-Bold.woff2` from the official upstream repository [googlefonts/manrope](https://github.com/googlefonts/manrope) (master), redistributed unchanged as `Manrope-700.woff2` (SHA-256 `f6c44e9b…2a052`). Its metrics match the shipped 400/600 files exactly (same family version); its OFL text is the one already in `public/fonts/Manrope-OFL.txt`. The CSS declares Manrope 400/600/700 and Fraunces 400.
