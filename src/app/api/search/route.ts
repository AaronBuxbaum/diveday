import {
  paletteAnswerFacts,
  paletteAnswerView,
  paletteQueryNames,
} from "@/features/day/palette-answer";
import { resolveRecentRecords, searchShop } from "@/features/platform/search";
import { STAFF_API_NO_STORE, staffApiRoute } from "@/features/platform/staff-api-route";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { parseRecentParam } from "@/lib/platform/recent-refs";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

/**
 * The command palette's only data source. A GET so the browser can fire one per keystroke without
 * queuing behind Server Actions' per-client POST serialization (or behind an in-flight mutation
 * action).
 */
export const GET = staffApiRoute({
  run: async ({ request, db, shop }) => {
    const { searchParams } = new URL(request.url);
    const query = searchParams.get("q") ?? "";

    const locale = await requestLocale(shop.defaultLocale);
    // ⌘K opening on its recents: the device holds ids, the words are read here.
    if (searchParams.has("recent")) {
      const refs = parseRecentParam(searchParams.get("recent"));
      const recent = await resolveRecentRecords(db, shop.id, refs, shop.timezone, locale);
      return Response.json({ ...recent, answer: null }, { headers: STAFF_API_NO_STORE });
    }
    const results = await searchShop(db, {
      shopId: shop.id,
      rawQuery: query,
      timeZone: shop.timezone,
      locale,
    });
    // **Ask it, and it answers** (ADR 20260906-before-you-ask, decision 3).
    const now = nowDate();
    const naming = paletteQueryNames({
      query,
      today: calendarDateInTimezone(now, shop.timezone),
      locale,
      divers: results.divers,
      trips: results.trips,
    });
    const facts = naming
      ? await paletteAnswerFacts(db, { shopId: shop.id, naming, timeZone: shop.timezone, now })
      : null;
    const answer = facts
      ? paletteAnswerView(facts, {
          shopSlug: shop.slug,
          locale,
          timeZone: shop.timezone,
          t: staffTranslator(locale),
        })
      : null;

    return Response.json({ ...results, answer }, { headers: STAFF_API_NO_STORE });
  },
});
