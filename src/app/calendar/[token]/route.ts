import { getDb } from "@/db/client";
import {
  FEED_FUTURE_DAYS,
  FEED_PAST_DAYS,
  feedDocument,
  listFeedTrips,
  tokenFromFeedSegment,
  touchCalendarFeed,
  verifyCalendarFeed,
} from "@/features/crew-and-boats/calendar-sync";
import { tokenRoute } from "@/features/platform/token-route";
import { toDiverLocale } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";
import { nowDate } from "@/lib/time/clock";

/** The staff calendar subscription feed (docs ADR 20260730-calendar-feed-subscriptions). */
export const GET = tokenRoute({
  // **What a poll costs, on the same line every page writes.** A route handler has no render pass
  // to count in, so the feed opens a scope of its own and names it by the route template — never
  // the URL, which is the capability.
  countQueriesAs: "/calendar/[token]",
  throttle: [{ bucket: "calendar-feed", limit: RATE_LIMITS.calendarFeed, by: "token" }],
  // One response for every failure — unknown token, revoked link, or a person who has since lost
  // their staff role.
  open: async ({ token }) =>
    verifyCalendarFeed(await getDb(), { token: tokenFromFeedSegment(token) }),
  run: async ({ request, token, opened: feed }) => {
    const db = await getDb();
    const now = nowDate();
    const trips = await listFeedTrips(db, {
      shopId: feed.shopId,
      personId: feed.personId,
      scope: feed.scope,
      now,
    });

    // The shop's locale, not the request's: the "browser" here is a calendar
    // bot whose Accept-Language says nothing about who reads the calendar.
    const t = staffTranslator(toDiverLocale(feed.shopLocale));
    const origin = new URL(`/calendar/${token}`, request.url).origin;

    const file = feedDocument({
      trips,
      origin,
      shopSlug: feed.shopSlug,
      now,
      labels: {
        calendarName: t(
          feed.scope === "shop_trips" ? "feed.shopTripsName" : "feed.assignmentsName",
          {
            shop: feed.shopSlug,
          },
        ),
        crew: t("feed.crew"),
        course: t("feed.course"),
        day: (dayNumber) => t("feed.day", { number: dayNumber }),
      },
    });

    await touchCalendarFeed(db, { shopId: feed.shopId, feedId: feed.feedId, now });

    return new Response(file, {
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        // Inline, not an attachment: a subscribing client fetches this
        // repeatedly and must never be told to save it as a file.
        "Content-Disposition": `inline; filename="${feed.shopSlug}-${feed.scope}.ics"`,
        // The response is credentialed and per-person; nothing in front of us may hold a copy.
        "Cache-Control": "private, no-store",
        // A feed URL must never end up in a search index or a referrer log.
        "X-Robots-Tag": "noindex, nofollow",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "X-DiveDay-Feed-Window": `${FEED_PAST_DAYS}/${FEED_FUTURE_DAYS}`,
      },
    });
  },
});
