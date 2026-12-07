"use server";

import { z } from "zod";
import { canPersonCallDayBlowout, canPersonRefund } from "@/db/accounts/authz";
import { recordTripActivity } from "@/db/platform/operations";
import { callDayBlowout, listDayBlowoutDepartures } from "@/db/trips/blowouts";
import { allValues } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { trackEvent } from "@/lib/platform/analytics";
import { log } from "@/lib/platform/log";
import { uuidParam } from "@/lib/platform/uuid";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { parseBlowoutPreferences } from "@/lib/trips/blowout-preferences";
import { dayBlowoutBounds, dayBlowoutCallable } from "@/lib/trips/day-blowout";

/**
 * **One weather call for the selected departures of a day** (ADR
 * 20261009-day-weather-call). Owner, manager and captain only
 * (`canCallDayBlowout`); the single-trip
 * call stays open to all staff. A caller without the refund right (`canRefund`,
 * H-20260724-staff-role-reach) cancels and tells the divers but leaves the money captured for an owner
 * or manager to release (H-20261013-call-off-queues-refunds).
 *
 * **The server decides what is called** (security review L2): the submitted
 * ids are re-read against this date's departures in the shop's own zone, and
 * only those that can still be called go ahead — another day's, one underway,
 * one already called. Every id it does not call is reported as skipped, never
 * silently dropped.
 *
 * Every departure goes through the single-trip blow-out, so its record,
 * refunds and messages are what calling it alone would have made; the day call
 * only orders the work so no diver is offered a sister it is cancelling.
 */
export const callDayBlowoutAction = defineAction({
  gate: [{ allow: canPersonCallDayBlowout, refusal: { notice: "day-blowout-not-authorized" } }],
  bound: z.string(),
  input: z.object({ alternativeTripId: allValues(), tripId: allValues() }),
  run: async (ctx, form, date) => {
    const { db, session } = ctx;
    const shop = await ctx.shop();
    const back = ctx.path("schedule", "blowout", "day", date);
    if (!isValidCalendarDate(date)) return land(back, "error");
    const preferredAlternativeTripIds = parseBlowoutPreferences(form.alternativeTripId);
    if (!preferredAlternativeTripIds) return land(back, "alternatives-invalid");
    const submitted = [
      ...new Set(form.tripId.map((value) => String(value)).filter((value) => uuidParam(value))),
    ];
    if (submitted.length === 0) return land(back, "day-none");

    const now = nowDate();
    const departures = await listDayBlowoutDepartures(
      db,
      shop.id,
      dayBlowoutBounds(date, shop.timezone),
    );
    const { callable, skipped: refused } = dayBlowoutCallable(departures, submitted, now);
    const results =
      callable.length > 0
        ? await callDayBlowout(db, {
            shopId: shop.id,
            tripIds: callable,
            calledByPersonId: session.user.personId,
            now,
            preferredAlternativeTripIds,
            // A captain may call the day; only a refund holder moves the money (H-20261013-call-off-queues-refunds).
            refunds: (await canPersonRefund(db, shop.id, session.user.personId))
              ? "release"
              : "queue",
          })
        : [];

    let called = 0;
    for (const { tripId, outcome } of results) {
      if (!outcome.ok) continue;
      called += 1;
      // Each departure's own trail, whatever happens to the next one's.
      try {
        await trackEvent({
          name: "blowout_called",
          resumed: outcome.resumed,
          total: outcome.total,
          sent: outcome.sent,
          failed: outcome.failed,
          noEmail: outcome.noEmail,
        });
        if (!outcome.resumed) {
          await recordTripActivity(db, {
            shopId: shop.id,
            tripId,
            actorPersonId: session.user.personId,
            entry: { code: "blowout_called" },
          });
        }
      } catch (error) {
        log("blowout.day_activity_failed", "error", {
          tripId,
          errorCode: error instanceof Error ? error.name : "unknown_error",
        });
      }
      ctx.revalidate(ctx.path("trips", tripId));
    }
    ctx.revalidate(ctx.path("schedule", "board"));
    ctx.revalidate(ctx.path());

    const skipped = refused + (results.length - called);
    return skipped > 0
      ? land(back, "day-partly", { extra: { called, skipped } })
      : land(back, "day-called", { extra: { count: called } });
  },
});
