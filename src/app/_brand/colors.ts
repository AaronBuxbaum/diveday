/** **The brand's literal hex values, for the four places a CSS token cannot reach.** */

/** The mark's ground: flat `--primary`, light mode — Logbook draws no gradients. */
export const MARK_GROUND = "#0b6e8a";

/** The bubbles rising off it — foam, and the one coral highlight. */
export const MARK_FOAM = "#eafcff";
export const MARK_CORAL = "#d97a1e";

/**
 * What colours the browser chrome above the page, per skin. Safari reads the `<meta
 * name="theme-color">` this feeds and **not** `manifest.ts`'s `theme_color`, because the manifest's
 * value never reaches iOS without the document's own tag.
 */
export const THEME_COLORS = [
  { media: "(prefers-color-scheme: light)", color: "#ffffff" },
  { media: "(prefers-color-scheme: dark)", color: "#162129" },
] as const;
