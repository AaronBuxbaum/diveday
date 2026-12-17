import { getDb } from "@/db/client";
import { canPersonExportShopData } from "@/db/export";
import { getShopById } from "@/db/shop-setup/shops";
import { stepUpChallengeUrl } from "@/features/accounts/security-step-up";
import { requireStaffSession } from "@/features/accounts/session";
import { hasRequiredStepUp } from "@/features/accounts/step-up";
import { requestLocale } from "@/i18n/request";
import { type MonthRef, parseMonthKey } from "@/lib/time/calendar";
import { nowDate } from "@/lib/time/clock";
import { utcToWallTime } from "@/lib/time/zoned";
import { crewSheetFile } from "./crew-sheet-file";

/** **The crew sheet for one month, as a CSV** (N-43). */
export async function GET(request: Request) {
  const session = await requireStaffSession();
  const db = await getDb();
  if (!(await canPersonExportShopData(db, session.user.shopId, session.user.personId))) {
    return new Response("The crew sheet is limited to the shop's owner or manager.", {
      status: 403,
    });
  }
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

  const shop = await getShopById(db, session.user.shopId);
  if (!shop) return new Response("Shop not found", { status: 404 });

  const requested = url.searchParams.get("month");
  const wall = utcToWallTime(nowDate(), shop.timezone);
  const thisMonth: MonthRef = { year: wall.year, month: wall.month };
  const month = requested === null ? thisMonth : parseMonthKey(requested);
  if (!month) return new Response("Expected month=YYYY-MM", { status: 400 });

  const locale = await requestLocale(shop.defaultLocale);
  const { fileName, csv } = await crewSheetFile(db, shop, month, locale);

  return new Response(csv, {
    headers: {
      // `charset=utf-8` is load-bearing: crew names carry accents, and a
      // spreadsheet that guesses the encoding renders "Nuñez" as mojibake.
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
    },
  });
}
