# font-faces

`scripts/check-font-faces.mjs` holds the self-hosted typefaces in `src/app/_fonts/fonts.ts`. `next/font/local` writes a call's CSS variable from the call's constant name, whatever family the call declares, so a subset call declaring a family no constant is named for, or a variable `globals.css` reads that no family-named call writes, paints every word in the fallback face. Nothing fails until the pixels do.

It refuses, reading the source as text:

- a `localFont` call whose declared `font-family` is no constant's name, and a scan that finds no call;
- a font variable set in `globals.css` other than `--font-atkinson`, `--font-noto-symbols`, `--font-plex-mono` and `--font-plex-sans`, and one of those that no call named for its family writes;
- a file a call loads that is not in `src/app/_fonts`;
- a `notoSymbolsSymbols` unicode range other than the product glyphs in `PRODUCT_SYMBOLS`;
- a glyph in the symbol ranges, in any locale bundle or `.tsx` under `src` (`\u` escapes read), that neither the subset nor another face (`OTHER_FACES`) draws.

A new symbol means a new subset: add it to `PRODUCT_SYMBOLS` and the call's range, re-subset the binary, verify it, and update the digest `src/app/_fonts/fonts.test.ts` pins.
