import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { AfterState } from "@/app/(token)/ready/[token]/_components/AfterState";
import { DeadLink } from "@/components/DeadLink";
import { ExpiredLinkCard } from "@/components/ExpiredLinkCard";
import { RecapWaitingCard } from "@/components/RecapWaitingCard";
import { buttonClass } from "@/components/ui/button";
import { openRecapLink } from "@/db/after-the-dive/recap-links";
import { getDb } from "@/db/client";
import type { RecapSite } from "@/features/after-the-dive/recap";
import { recapPageStateCached } from "@/features/after-the-dive/recap";
import {
  buildAfterStateProps,
  recapBuddyLinkUrl,
} from "@/features/after-the-dive/recap-after-state";
import { connectionForRoute } from "@/features/platform/render-connection";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale, requestTranslator } from "@/i18n/request";
import { publicAppUrl } from "@/lib/messages/notifications";
import { publicSchedulePath } from "@/lib/public-site/public-routes";
import { openGraphSite } from "@/lib/public-site/site-metadata";
import { cachedListFormat } from "@/lib/time/intl-cache";
import {
  startTipAction,
  submitRecapPulseAction,
  submitReviewAction,
  unshareRecapPhotoAction,
  uploadRecapPhotoAction,
} from "./actions";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  const { token } = await params;
  const t = diverTranslator(await requestLocale());
  // The link's epoch is read from the booking, so this is a request-time read.
  await connection();
  const bookingId = await openRecapLink(await getDb(), token);
  const state = bookingId ? await recapPageStateCached(bookingId) : null;
  const data = state?.kind === "recap" ? state.data : null;
  if (!data) {
    return { title: t("recap.metaTitle"), robots: { index: false, follow: false } };
  }
  // Bearer-token page: the URL itself is the credential, so whoever already has the link can see
  // the whole page — but a link-preview unfurl (Slack, iMessage,...) renders for bystanders who
  // never clicked it, so it carries only the trip, the shop and the sites: never a diver's data.
  const { shop, trip, sites } = data;
  const siteNames = sitesSentence(sites, shop.defaultLocale);
  const ogTitle = `${trip.title} · ${shop.name}`;
  const ogDescription = siteNames
    ? `A dive recap from ${shop.name} — ${siteNames}.`
    : `A dive recap from ${shop.name}.`;
  return {
    title: t("recap.metaTitle"),
    robots: { index: false, follow: false },
    // No `url`: this is a bearer-token page, and `og:url` would put the
    // capability itself in a meta tag that unfurls for bystanders who never
    // clicked the link (docs/engineering/capability-telemetry-runbook.md).
    openGraph: { ...openGraphSite, title: ogTitle, description: ogDescription },
  };
}

/** Name the sites in prose: "French Reef", "French Reef and Molasses", etc. */
function sitesSentence(sites: RecapSite[], locale: string): string | null {
  const names = sites.map((s) => s.name);
  if (names.length === 0) return null;
  return cachedListFormat(locale, { type: "conjunction" }).format(names);
}

// `instant = true`: this route has a real static shell. See ADR 20260804-instant-navigation.
export const instant = true;

/**
 * **The recap link, folded into the thread** — ADR 20260827-the-divers-thread, decision 4 (slice
 * 7d).
 */
export default async function DiveRecapPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{
    photo?: string;
    tip?: string;
    review?: string;
    pulse?: string;
  }>;
}) {
  await connectionForRoute("/recap/[token]");
  const { token } = await params;
  const { photo, tip, review, pulse } = await searchParams;
  // A dead link resolves no shop, so there is no `shops.default_locale` to fall
  // back to — negotiate from the visitor's own device alone for those branches.
  const anonT = diverTranslator(await requestLocale());
  const bookingId = await openRecapLink(await getDb(), token);
  if (!bookingId) {
    // `DeadLink` with no shop: `EntryDone`'s warm terminal pattern (docs/design/principles.md #4)
    // under DiveDay's wordmark, the `expired` mark — a drawn clock (ADR 20260827-first-light,
    // decision 2) — the app-wide "this link has run out" mark, decorative.
    return <DeadLink t={anonT} />;
  }

  const db = await getDb();
  const state = await recapPageStateCached(bookingId);
  if (state.kind === "unknown") {
    // The signature verified and resolved no booking at all — a booking deleted out from under a
    // link DiveDay itself signed.
    return <DeadLink t={anonT} />;
  }

  if (state.kind !== "recap") {
    const deadT = diverTranslator(await requestLocale(state.shop.defaultLocale));
    if (state.kind === "departure-cancelled") {
      // **The departure was called off, and this is the same sentence `/ready` already says to this
      // diver** (`ready/[token]/page.tsx`'s stranded branch).
      return (
        <ExpiredLinkCard
          glyph="cancelled"
          title={deadT("booking.cancelledHeading")}
          text={deadT("ready.tripCancelledBody")}
          shop={state.shop}
          t={deadT}
        >
          <Link href={publicSchedulePath(state.shop.slug)} className={buttonClass()}>
            {deadT("recap.seeWhatsNext")}
          </Link>
        </ExpiredLinkCard>
      );
    }

    if (state.kind === "waiting") return <RecapWaitingCard shop={state.shop} t={deadT} />;

    // **The booking tier** (ADR 20260827-first-light, decision 3): a diver is holding a phone and
    // the link does not work, and their one question is who to ask.
    const didNotDive = review === "did_not_dive" || photo === "cancelled";
    return (
      <DeadLink
        t={deadT}
        next={deadT(didNotDive ? "recap.didNotDiveBody" : "recap.noRecapBody")}
        shop={state.shop}
      />
    );
  }

  const { data } = state;
  const { locale, t } = await requestTranslator(data.shop.defaultLocale);
  const props = await buildAfterStateProps({
    db,
    data,
    bookingId,
    locale,
    t,
    // A recap link is shareable and lives 180 days: it never mints a handoff
    // and never reads the person's other bookings.
    mintHandoff: false,
    delivered: false,
    params: { review, photo, tip, pulse },
    actions: {
      submitReview: submitReviewAction.bind(null, token),
      uploadPhoto: uploadRecapPhotoAction.bind(null, token),
      unsharePhoto: unshareRecapPhotoAction.bind(null, token),
      startTip: startTipAction.bind(null, token),
      submitPulse: submitRecapPulseAction.bind(null, token),
    },
  });

  // **The buddy seat**: the recap's own page and nowhere else, since `/ready`
  // renders this same component before the dive (`recapBuddyLinkUrl`).
  const buddyLinkUrl = recapBuddyLinkUrl(data.shop, bookingId, publicAppUrl());

  return (
    <DiverIntlProvider
      locale={locale}
      timeZone={data.shop.timezone}
      namespaces={["recap", "common", "booking", "reviews", "trip"]}
    >
      <AfterState context={{ ...props, buddyLinkUrl, logFilePath: `/recap/${token}/log` }} />
    </DiverIntlProvider>
  );
}
