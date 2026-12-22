import { openRecapLink } from "@/db/after-the-dive/recap-links";
import { getDb } from "@/db/client";
import {
  type DiveLogEntry,
  diveLogCsv,
  diveLogDisposition,
  diveLogFormat,
  diveLogUddf,
} from "@/features/after-the-dive/dive-log-export";
import { recapPageStateCached } from "@/features/after-the-dive/recap";
import { tokenRoute } from "@/features/platform/token-route";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";
import { nowDate } from "@/lib/time/clock";

/**
 * **The diver's log entry as a file**: `?format=csv` or `?format=uddf`, for the departure this
 * signed recap link belongs to.
 */
export const GET = tokenRoute({
  throttle: [{ bucket: "recap-log", limit: RATE_LIMITS.capabilityAction, by: "address" }],
  open: async ({ request, token }) => {
    const format = diveLogFormat(new URL(request.url).searchParams.get("format"));
    const bookingId = await openRecapLink(await getDb(), token);
    const state = format && bookingId ? await recapPageStateCached(bookingId) : null;
    return format && state?.kind === "recap" ? { format, data: state.data } : null;
  },
  run: async ({ opened: { format, data } }) => {
    const entry: DiveLogEntry = {
      shopName: data.shop.name,
      tripTitle: data.trip.title,
      startsAt: data.trip.startsAt,
      timeZone: data.shop.timezone,
      siteNames: data.diveRecord
        ? data.diveRecord.actualSiteNames
        : data.sites.map((site) => site.name),
      waterTemperatureC: data.trip.waterTemperatureC,
      visibilityMeters: data.trip.visibilityMeters,
      surfaceConditions: data.trip.surfaceConditions,
    };
    const body = format === "csv" ? diveLogCsv(entry) : diveLogUddf(entry, nowDate());
    return new Response(body, {
      headers: {
        "Content-Type":
          format === "csv" ? "text/csv; charset=utf-8" : "application/xml; charset=utf-8",
        "Content-Disposition": diveLogDisposition(entry, format),
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex",
      },
    });
  },
});
