import { strToU8, zipSync } from "fflate";
import { stepUpChallengeUrl } from "@/features/accounts/security-step-up";
import { hasRequiredStepUp } from "@/features/accounts/step-up";
import { monthEndFiles } from "@/features/money/bookkeeper";
import { staffShopRoute } from "@/features/platform/staff-shop-route";
import { requestLocale } from "@/i18n/request";
import { monthKey, parseMonthKey } from "@/lib/time/calendar";
import { nowDate } from "@/lib/time/clock";

/**
 * **"Download month-end files"**: the month's report, orders and crew sheet as one zip, the three
 * downloads a bookkeeper asks for at month end.
 */
export const GET = staffShopRoute({
  allow: "exportShopData",
  refusal: "Month-end files are limited to the shop's owner or manager.",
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
    const month = parseMonthKey(url.searchParams.get("month"));
    if (!month) return new Response("Expected month=YYYY-MM", { status: 400 });

    const files = await monthEndFiles(
      db,
      shop,
      month,
      nowDate(),
      await requestLocale(shop.defaultLocale),
    );
    const zip = zipSync(
      Object.fromEntries(files.map((file) => [file.fileName, strToU8(file.csv)])),
    );
    return new Response(zip, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="diveday-month-end-${shop.slug}-${monthKey(month)}.zip"`,
        "Cache-Control": "no-store",
      },
    });
  },
});
