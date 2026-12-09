import { ImageResponse } from "next/og";
import { CARD_STYLE, OG_CACHE, OG_COLORS, OG_WORDMARK, ogCredit, ogFooter } from "@/app/_og/card";
import { getDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { readMorningReport } from "@/features/public-site/morning-report";
import { allowSvgRasterization } from "@/features/public-site/og-rasterizer";
import { marineLifeNamesIn } from "@/i18n/marine-life-labels";
import { nowDate } from "@/lib/time/clock";
import { formatPlannedDateTimeTz } from "@/lib/time/format";

// i18n-exempt-file: link-preview card rendered for crawlers with no visitor
// locale context, the same carve-out as the shop's own `opengraph-image.tsx`.
/**
 * The card a shop posts its Morning Report with: its newest crew record, in
 * the crew's words, under the day and time of the dive with its zone, since
 * a shared card is read days later and far away. A shop with no record this week, or with public
 * the Morning Report off, gets the plain card, which says nothing about why.
 */
export const alt = "A dive shop's latest report from the water on DiveDay.";

export const size = { width: 1200, height: 630 };

export const contentType = "image/png";

function plainCard() {
  return new ImageResponse(
    <div style={CARD_STYLE}>
      {OG_WORDMARK}
      <div style={{ display: "flex", fontSize: 56, fontWeight: 600, letterSpacing: "-0.03em" }}>
        Morning Report
      </div>
      {ogFooter()}
    </div>,
    { ...size, headers: OG_CACHE.seats },
  );
}

export default async function MorningReportImage({
  params,
}: {
  params: Promise<{ shopSlug: string }>;
}) {
  const { shopSlug } = await params;
  await allowSvgRasterization();
  const db = await getDb();
  const shop = await getShopBySlug(db, shopSlug);
  if (!shop?.morningReportEnabled) return plainCard();
  const report = await readMorningReport(db, {
    shopId: shop.id,
    timeZone: shop.timezone,
    now: nowDate(),
  });
  const latest = report.days[0]?.dives[0];
  if (!latest) return plainCard();
  const names = marineLifeNamesIn(shop.defaultLocale);
  const seen = latest.species
    .map((entry) => (entry.slug ? names.get(entry.slug) : entry.name))
    .filter((name): name is string => Boolean(name))
    .slice(0, 3);
  const facts = [
    latest.visibility ? `Visibility ${latest.visibility}` : null,
    latest.current ? `Current ${latest.current}` : null,
  ].filter((fact): fact is string => Boolean(fact));

  return new ImageResponse(
    <div style={CARD_STYLE}>
      <div style={{ display: "flex", fontSize: 30, color: OG_COLORS.muted }}>
        {`${shop.name}, ${formatPlannedDateTimeTz(latest.at, shop.defaultLocale, shop.timezone)}`}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <div
          style={{
            display: "flex",
            fontSize: 72,
            fontWeight: 600,
            lineHeight: 1.05,
            letterSpacing: "-0.03em",
          }}
        >
          {latest.siteName ?? "Site not named"}
        </div>
        {facts.length > 0 ? (
          <div style={{ display: "flex", fontSize: 40 }}>{facts.join("   ")}</div>
        ) : null}
        {seen.length > 0 ? (
          <div style={{ display: "flex", fontSize: 32, color: OG_COLORS.muted }}>
            {`Seen: ${seen.join(", ")}`}
          </div>
        ) : null}
      </div>
      {ogCredit()}
    </div>,
    { ...size, headers: OG_CACHE.seats },
  );
}
