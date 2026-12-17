/** **The brand's literal hex values, for the four places a CSS token cannot reach.** */

/** The mark's ground: flat `--primary`, light mode — Logbook draws no gradients. */
export const MARK_GROUND = "#0b6e8a";

/** The bubbles rising off it — foam, and the one coral highlight. */
export const MARK_FOAM = "#eafcff";
export const MARK_CORAL = "#d97a1e";

/**
 * What colours the browser chrome above the page, per skin.
 *
 * `--surface`, not `--primary`: the staff shell's header is `bg-surface` and
 * sticks to the top, so this is literally the pixel row beneath the status bar
 * on every installed surface. A teal bar over a white header is a seam rather
 * than a brand.
 *
 * Safari reads the `<meta name="theme-color">` this feeds and **not**
 * `manifest.ts`'s `theme_color`, because the manifest's value never reaches
 * iOS without the document's own tag.
 */
export const THEME_COLORS = [
  { media: "(prefers-color-scheme: light)", color: "#ffffff" },
  { media: "(prefers-color-scheme: dark)", color: "#162129" },
] as const;
