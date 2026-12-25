import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EmbedCredit } from "@/components/EmbedCredit";
import { getDb } from "@/db/client";
import { listBoats } from "@/features/crew-and-boats/boats";
import { shopBySlugCached } from "@/features/platform/shops-cached";
import { requestTranslator } from "@/i18n/request";
import { publicAppUrl } from "@/lib/messages/notifications";
import { isEmbedWidget } from "@/lib/public-site/embed-routes";
import { publicSchedulePath } from "@/lib/public-site/public-routes";
import { nowDate } from "@/lib/time/clock";
import { EmbedHeightReporter } from "./_components/EmbedHeightReporter";
import { widgetBody } from "./_components/widget-bodies";

// The widget is only ever framed, so it paints inside its own shell like every
// route (ADR 20260804-instant-navigation).
export const instant = true;

/**
 * Four thin views of the shop's own content, each a fragment of a page a
 * search engine already has: never indexed as pages of their own.
 */
export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * **The embed catalogue's framed widgets** (Harbor — ADR
 * 20260901-diveday-reimagined, decision 2): `grid` (trips and courses as
 * cards), `departure` (one departure as a card, for a blog post), `courses`
 * (the list) and `reviews` (what divers said, from the published archive). Each exists only to be framed by `public/embed.js` on a shop's
 * own website — the proxy marks the path an embed request, so the layout drops
 * its chrome and admits framing — and each wears whatever the host page or the
 * shop set, through the same `BrandStyle` the storefront reads. Every card's
 * one action leaves the frame for the real page (`target="_top"`), because the
 * booking and its payment never run inside someone else's iframe (ADR
 * 20260726-schedule-embed).
 */
export default async function EmbedWidgetPage({
  params,
  searchParams,
}: {
  params: Promise<{ shopSlug: string; widget: string }>;
  searchParams: Promise<{ show?: string | string[]; credit?: string | string[] }>;
}) {
  const { shopSlug, widget } = await params;
  if (!isEmbedWidget(widget)) notFound();
  const db = await getDb();
  const shop = await shopBySlugCached(shopSlug);
  if (!shop) notFound();
  // Switched off on the Features page: the frame says nothing, as for a missing one.
  if (!shop.embedsEnabled || (widget === "courses" && !shop.coursesEnabled)) notFound();
  const { t, locale } = await requestTranslator(shop.defaultLocale);
  const { show, credit } = await searchParams;
  const showId = typeof show === "string" ? show : null;
  // The loader draws the crawlable credit on the host page and says so; a
  // frame hand-written without it keeps its own. One line per widget.
  const hostCarriesCredit = credit === "host";
  const boatName = new Map((await listBoats(db, shop.id)).map((boat) => [boat.id, boat.name]));
  const now = nowDate();
  const origin = publicAppUrl() ?? "";
  const widgetView = { db, shop, locale, t, origin, now, boatName };
  const body = await widgetBody(widget, showId, widgetView);
  if (body === null) {
    return (
      <main className="w-full">
        <EmbedHeightReporter empty />
      </main>
    );
  }

  return (
    <main className="w-full p-3">
      {body}
      {hostCarriesCredit ? null : (
        <EmbedCredit href={`${origin}${publicSchedulePath(shopSlug)}`} target="_top">
          {t("shopChrome.credit")}
        </EmbedCredit>
      )}
      <EmbedHeightReporter />
    </main>
  );
}
