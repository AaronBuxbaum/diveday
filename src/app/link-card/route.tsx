import { ImageResponse } from "next/og";
import { CARD_STYLE, OG_COLORS, OG_WORDMARK, ogFooter } from "@/app/_og/card";
import { publicRoute } from "@/features/platform/public-route";
import { allowSvgRasterization } from "@/features/public-site/og-rasterizer";
import { diverTranslator } from "@/i18n/messages";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { LINK_CARD_SIZE } from "@/lib/public-site/site-metadata";

const t = diverTranslator(DEFAULT_DIVER_LOCALE);

/**
 * **The shared-link card for every public page.** The chrome — ground, wordmark, footer — comes
 * from `src/app/_og/card.tsx`, which every card shares; only the body below is this card's own.
 * `src/app/_og/card.test.tsx` holds this file to the same chrome obligations as the three
 * `opengraph-image.tsx` cards, and refuses a root metadata module that renders an image.
 */
export const GET = publicRoute({
  openBecause: "a link-preview crawler signs in nowhere, and the card names no shop",
  run: async () => {
    // Before any ImageResponse is built: Next's image optimizer disables libvips' SVG loader
    // process-wide, which is what @vercel/og rasterizes through.
    await allowSvgRasterization();

    return new ImageResponse(
      <div style={CARD_STYLE}>
        {OG_WORDMARK}

        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <div
            style={{
              display: "flex",
              fontSize: 76,
              fontWeight: 600,
              lineHeight: 1.1,
              letterSpacing: "-0.04em",
              maxWidth: 980,
            }}
          >
            {t("linkCards.site.headline")}
          </div>

          <div style={{ display: "flex", fontSize: 34, color: OG_COLORS.muted }}>
            {t("linkCards.site.facets")}
          </div>
        </div>

        {ogFooter()}
      </div>,
      LINK_CARD_SIZE,
    );
  },
});
