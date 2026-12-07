"use server";

import { getTripWithBooked } from "@/db/trips/trips";
import { defineAnswer } from "@/features/platform/server-action";
import { trackEvent } from "@/lib/platform/analytics";
import { uuidParam } from "@/lib/platform/uuid";
import { tripBound } from "./trip-config";

/**
 * Record the Trip surface's complete trip-packet action. The printable route
 * is opened by the browser in the same click, while this server action keeps
 * the event behind the same shop/session boundary as every other trip action.
 * It carries no trip id or diver data: the useful question is whether the
 * button is used, not which departure was printed.
 */
export const recordTripPrintPdfAction = defineAnswer({
  gate: "staff",
  bound: tripBound,
  run: async ({ db, shopId }, _input, tripId) => {
    if (!uuidParam(tripId)) return;
    const trip = await getTripWithBooked(db, shopId, tripId);
    if (!trip) return;
    await trackEvent({ name: "trip_print_pdf_clicked", surface: "trip_overview" });
  },
});
