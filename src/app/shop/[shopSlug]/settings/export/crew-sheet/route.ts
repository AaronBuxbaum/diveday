import { stepUpChallengeUrl } from "@/features/accounts/security-step-up";
import { hasRequiredStepUp } from "@/features/accounts/step-up";
import { crewSheetFile } from "@/features/crew-and-boats/crew-sheet";
import { staffShopRoute } from "@/features/platform/staff-shop-route";
import { requestLocale } from "@/i18n/request";
import { type MonthRef, parseMonthKey } from "@/lib/time/calendar";
import { nowDate } from "@/lib/time/clock";
import { utcToWallTime } from "@/lib/time/zoned";

/** **The crew sheet for one month, as a CSV** (N-43). */
export const GET = staffShopRoute({
  allow: "exportShopData",
  refusal: "The crew sheet is limited to the shop's owner or manager.",
  run: async ({ request, db, shop, session }) => {
    const url = new URL(request.url);
    if (!(await hasRequiredStepUp(db, session, "export"))) {
      return Response.redirect(
        new URL(
          stepUpChallengeUrl(session.user.shopSlug, "export", `${url.pathname}${url.search}`),
          request.url,
        ),
        303,
      );
    }

    const requested = url.searchParams.get("month");
    const now = nowDate();
    const wall = utcToWallTime(now, shop.timezone);
    const thisMonth: MonthRef = { year: wall.year, month: wall.month };
    const month = requested === null ? thisMonth : parseMonthKey(requested);
    if (!month) return new Response("Expected month=YYYY-MM", { status: 400 });

    const locale = await requestLocale(shop.defaultLocale);
    const { fileName, csv } = await crewSheetFile(db, shop, month, now, locale);

    return new Response(csv, {
      headers: {
        // `charset=utf-8` is load-bearing: crew names carry accents, and a
        // spreadsheet that guesses the encoding renders "Nuñez" as mojibake.
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  },
});
