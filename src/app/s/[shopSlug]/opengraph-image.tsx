import { ImageResponse } from "next/og";
import { CARD_STYLE, OG_CACHE, OG_COLORS, OG_WORDMARK, ogCredit, ogFooter } from "@/app/_og/card";
import { RawImage } from "@/components/ui/RawImage";
import { getDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { allowSvgRasterization } from "@/features/public-site/og-rasterizer";
import { diverTranslator } from "@/i18n/messages";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";

const t = diverTranslator(DEFAULT_DIVER_LOCALE);

/** The unfurl card for a shop's public schedule link. */
export const alt = t("linkCards.schedule.alt");

export const size = { width: 1200, height: 630 };

export const contentType = "image/png";

function genericCard() {
  return new ImageResponse(
    <div style={CARD_STYLE}>
      {OG_WORDMARK}
      <div style={{ display: "flex", fontSize: 56, fontWeight: 600, letterSpacing: "-0.03em" }}>
        {t("linkCards.schedule.title")}
      </div>
      {ogFooter()}
    </div>,
    { ...size, headers: OG_CACHE.seats },
  );
}

export default async function ScheduleOpenGraphImage({
  params,
}: {
  params: Promise<{ shopSlug: string }>;
}) {
  const { shopSlug } = await params;
  // Before any ImageResponse is built: Next's image optimizer disables libvips' SVG loader
  // process-wide, which is what @vercel/og rasterizes through.
  await allowSvgRasterization();
  const db = await getDb();
  const shop = await getShopBySlug(db, shopSlug);
  if (!shop) return genericCard();

  // **The shop's card, not ours**: DiveDay's wordmark and tagline would be DiveDay talking on a
  // link a shop posts to its own audience (docs/design/brand.md's "let the shop and the user's
  // work stay in the foreground"). The name leads and the credit sits at the foot.
  return new ImageResponse(
    <div style={CARD_STYLE}>
      {shop.logoUrl?.startsWith("https://") ? (
        // The uploaded mark is optional, and the card remains readable when a
        // shop has not set one. An uploaded mark is an absolute storage URL;
        // the demo's bundled one is a root-relative path the renderer cannot
        // fetch, so the card leaves it off rather than failing.
        <RawImage
          src={shop.logoUrl}
          alt=""
          width="96"
          height="96"
          style={{ objectFit: "cover", marginBottom: 24 }}
        />
      ) : null}
      <div style={{ display: "flex", fontSize: 30, color: OG_COLORS.muted }}>
        {diverTranslator(shop.defaultLocale)("linkCards.schedule.title")}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <div
          style={{
            display: "flex",
            fontSize: 68,
            fontWeight: 600,
            lineHeight: 1.1,
            letterSpacing: "-0.03em",
            maxWidth: 1000,
          }}
        >
          {shop.name}
        </div>
      </div>
      {ogCredit()}
    </div>,
    { ...size, headers: OG_CACHE.shop },
  );
}
