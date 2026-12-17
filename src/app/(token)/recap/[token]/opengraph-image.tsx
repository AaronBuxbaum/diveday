import { ImageResponse } from "next/og";
import { CARD_STYLE, OG_COLORS, OG_WORDMARK, ogFooter } from "@/app/_og/card";
import { openRecapLink } from "@/db/after-the-dive/recap-links";
import { getDb } from "@/db/client";
import { getRecapPageData } from "@/features/after-the-dive/recap";
import { allowSvgRasterization } from "@/features/public-site/og-rasterizer";
import { diverTranslator } from "@/i18n/messages";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { formatShortDate } from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";

/** The unfurl card for a shared recap link: shop, trip, date and sites, never a diver's data. */
export const alt = diverTranslator(DEFAULT_DIVER_LOCALE)("linkCards.recap.alt");

export const size = { width: 1200, height: 630 };

export const contentType = "image/png";

function genericCard() {
  return new ImageResponse(
    <div style={CARD_STYLE}>
      {OG_WORDMARK}
      <div style={{ display: "flex", fontSize: 56, fontWeight: 600, letterSpacing: "-0.03em" }}>
        {diverTranslator(DEFAULT_DIVER_LOCALE)("linkCards.recap.title")}
      </div>
      {ogFooter()}
    </div>,
    size,
  );
}

export default async function RecapOpenGraphImage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  // Before any ImageResponse is built: Next's image optimizer disables libvips' SVG loader
  // process-wide, which is what @vercel/og rasterizes through.
  await allowSvgRasterization();
  const bookingId = await openRecapLink(await getDb(), token);
  if (!bookingId) return genericCard();

  const db = await getDb();
  const data = await getRecapPageData(db, bookingId);
  if (!data) return genericCard();

  const { shop, trip, sites } = data;
  const when = formatShortDate(trip.startsAt, shop.defaultLocale, shop.timezone);
  const siteNames = sites.map((s) => s.name);
  const siteLine =
    siteNames.length > 0
      ? cachedListFormat(shop.defaultLocale, { type: "conjunction" }).format(siteNames)
      : null;

  return new ImageResponse(
    <div style={CARD_STYLE}>
      {OG_WORDMARK}
      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <div style={{ display: "flex", fontSize: 30, color: OG_COLORS.muted }}>{shop.name}</div>
        <div
          style={{
            display: "flex",
            fontSize: 64,
            fontWeight: 600,
            lineHeight: 1.1,
            letterSpacing: "-0.03em",
            maxWidth: 1000,
          }}
        >
          {trip.title}
        </div>
        {siteLine ? (
          <div style={{ display: "flex", fontSize: 32, color: OG_COLORS.muted, maxWidth: 1000 }}>
            {siteLine}
          </div>
        ) : null}
      </div>
      {ogFooter(diverTranslator(DEFAULT_DIVER_LOCALE)("linkCards.recap.footer", { when }))}
    </div>,
    size,
  );
}
