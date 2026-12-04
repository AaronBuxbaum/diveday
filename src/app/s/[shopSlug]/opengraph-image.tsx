import { ImageResponse } from "next/og";
import { CARD_STYLE, OG_CACHE, OG_COLORS, OG_WORDMARK, ogCredit, ogFooter } from "@/app/_og/card";
import { getDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { allowSvgRasterization } from "@/features/public-site/og-rasterizer";

// i18n-exempt-file: link-preview card rendered for crawlers with no visitor
// locale context, the same carve-out as the root `opengraph-image.tsx`.
/**
 * The unfurl card for a shop's public schedule link. A shop sharing its own
 * schedule deserves better than the generic DiveDay card the root
 * `opengraph-image.tsx` renders everywhere — this one names the shop. Kept to
 * the same non-personal fact the schedule page itself shows an anonymous
 * visitor (the shop's name); no trip, roster, or diver data. An unknown slug
 * renders the same generic card a dead link would, disclosing nothing about
 * why (mirrors `src/app/(token)/recap/[token]/opengraph-image.tsx`).
 */
export const alt = "A dive shop's schedule on DiveDay.";

export const size = { width: 1200, height: 630 };

export const contentType = "image/png";

function genericCard() {
  return new ImageResponse(
    <div style={CARD_STYLE}>
      {OG_WORDMARK}
      <div style={{ display: "flex", fontSize: 56, fontWeight: 600, letterSpacing: "-0.03em" }}>
        Dive schedule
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
  // Before any ImageResponse is built: Next's image optimizer disables
  // libvips' SVG loader process-wide, which is what @vercel/og rasterizes
  // through. See src/features/public-site/og-rasterizer.ts — the failure mode is a severed
  // socket, not an error page.
  await allowSvgRasterization();
  const db = await getDb();
  const shop = await getShopBySlug(db, shopSlug);
  if (!shop) return genericCard();

  // **The shop's card, not ours.** The wordmark used to lead at 40px and the
  // tagline used to close; both are DiveDay talking on a link a shop posts to
  // its own audience (issue #810, docs/design/brand.md's "let the shop and the
  // user's work stay in the foreground"). The name leads now and the credit
  // sits at the foot.
  return new ImageResponse(
    <div style={CARD_STYLE}>
      {shop.logoUrl?.startsWith("https://") ? (
        // The uploaded mark is optional, and the card remains readable when a
        // shop has not set one. An uploaded mark is an absolute storage URL;
        // the demo's bundled one is a root-relative path the renderer cannot
        // fetch, so the card leaves it off rather than failing.
        // biome-ignore lint/performance/noImgElement: ImageResponse needs a direct remote image
        <img
          src={shop.logoUrl}
          alt=""
          width="96"
          height="96"
          style={{ objectFit: "cover", marginBottom: 24 }}
        />
      ) : null}
      {/* The same three-zone rhythm as the departure card — a small line at
          the top, the subject in the middle, the credit at the foot — so the
          two read as one family rather than as two layouts. */}
      <div style={{ display: "flex", fontSize: 30, color: OG_COLORS.muted }}>Dive schedule</div>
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
