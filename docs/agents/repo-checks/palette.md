# palette

`scripts/check-palette.mjs` resolves the colour tokens in `src/app/globals.css` and measures each ink on the fills it sits on, with `contrastRatio` and `mixHex` from `src/lib/shop-setup/brand.ts`. Each refusal names the section in brackets, the palette, the pair and the ratio.

- **text-contrast**: by day and at night, every reading and status ink at AA (4.5:1) on the shell, the ground and the sunken fill; each status ink and the reading inks on that status's opaque wash; button ink on its fill; and the placeholder and empty date-mask colours on every form fill. Token references, `color-mix` with black and translucent mixes are resolved; any other colour form is refused as unresolvable rather than skipped.
- **night-palette**: the dark ground and surface are the brand's pinned `BRAND_DARK_GROUND` and `BRAND_DARK_SURFACE`; every wash is a drawn hex within 30 degrees of its signal's hue, never a `color-mix`, which goes grey over the dark shell; every ink at AA; the control edge at 3:1 (WCAG 1.4.11).
- **boat-palette**: both `.boat-mode` blocks, by day and at night, hold every ink and action label at the deck's 6:1 and each status on its wash; the selected and accent washes lean navy and the warning wash yellow; a status stays over 4.5:1 on a 15% fill of itself, which `check:styles` exempts the roll-call files on; the day ground is light and the night ground dark, sharing one navy and one safety yellow; and every token `:root` derives with `var(--…)` is redeclared on Boat mode from Boat's own colours, so the roll call never reads it in the office palette.

The fix is a colour that clears the ratio, drawn in both schemes where the token has both.
