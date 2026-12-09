"use server";

import { z } from "zod";
import { canPersonRefund } from "@/db/accounts/authz";
import { recordTripActivity } from "@/db/platform/operations";
import {
  applyDetailsToFutureSeries,
  cancelFutureSeriesTrips,
  cancelOffCadenceSeriesTrips,
  editSeriesCadence,
  setSeriesRepeat,
  setSeriesStandingCrew,
} from "@/db/trips/trips";
import { checkbox, formValue } from "@/features/platform/form-parse";
import { type ActionContext, defineAction, land } from "@/features/platform/server-action";
import { log } from "@/lib/platform/log";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  isValidWeekdaySet,
  MAX_INTERVAL_WEEKS,
  MIN_INTERVAL_WEEKS,
  weekdaySetFrom,
} from "@/lib/trips/recurrence";
import { tripConfigGate } from "./trip-config";

// Series-wide operations. A series is materialized as independent trips
// (20260719-recurring-trip-series); these iterate that instance set so staff
// can manage the whole run without touching every date by hand. Each settles
// back on the run's page under Schedule, opened from this date
// (`/schedule/series/[tripId]`, ADR 20261117-trip-page-clock).

/** The run's page under Schedule, opened from this date: where every series act lands. */
function seriesPath({ path }: ActionContext, tripId: string): string {
  return path("schedule", "series", tripId);
}

/** The run a page binds: the date it was opened from and its series. */
const seriesBound = z.object({ tripId: z.string(), seriesId: z.string() });

/**
 * Push this date's editable details across every upcoming date in the series,
 * and, when the confirm's crew switch was on the form, its crew as the run's
 * standing crew too (`setSeriesStandingCrew`). The switch is only on the form
 * when this date has a crew to stand; absent, the run's standing crew is left
 * as it was.
 */
const seriesDetailsForm = z.object({
  crewSwitch: formValue(),
  standingCrew: checkbox(),
});

export const applySeriesDetailsAction = defineAction({
  gate: tripConfigGate,
  bound: seriesBound,
  input: seriesDetailsForm,
  run: async (ctx, form, series) => {
    const { tripId, seriesId } = series;
    const back = seriesPath(ctx, tripId);
    const s = ctx.session;
    const db = ctx.db;
    const result = await applyDetailsToFutureSeries(
      db,
      s.user.shopId,
      seriesId,
      tripId,
      undefined,
      s.user.personId,
    );
    const crew =
      result && form.crewSwitch === "shown"
        ? await setSeriesStandingCrew(db, {
            shopId: s.user.shopId,
            seriesId,
            sourceTripId: tripId,
            standing: form.standingCrew,
            actorPersonId: s.user.personId,
          })
        : null;
    if (!result) {
      return land(back, "series-error");
    }
    ctx.revalidate(ctx.path("staffing"));
    ctx.revalidate(ctx.path());
    return crew && crew.skipped > 0
      ? land(back, "series-applied-crew-partial", { extra: { count: crew.skipped } })
      : result.skipped > 0
        ? land(back, "series-applied-partial")
        : crew && crew.updated > 0
          ? land(back, "series-applied-crew")
          : land(back, "series-applied");
  },
});

/**
 * Cancel every upcoming date in the series at once, each through the blow-out
 * cascade: its divers are told the run has stopped, card payments go back by
 * themselves, and what cannot is owed on Today (`cancelFutureSeriesTrips`).
 *
 * Config-gated like the rest of the series acts: a single date's call is the
 * crew's, a whole run's is the schedule's. The series id is a bound argument,
 * so the write is scoped by the session's shop, never by the id alone.
 */
export const cancelSeriesAction = defineAction({
  gate: tripConfigGate,
  bound: seriesBound,
  run: async (ctx, _input, series) => {
    const { tripId, seriesId } = series;
    const back = seriesPath(ctx, tripId);
    const s = ctx.session;
    const db = ctx.db;
    const now = nowDate();
    // An instructor may call a run off; only a refund holder moves the money (H-20261013-call-off-queues-refunds).
    const refunds = (await canPersonRefund(db, s.user.shopId, s.user.personId))
      ? "release"
      : "queue";
    const result = await cancelFutureSeriesTrips(db, {
      shopId: s.user.shopId,
      seriesId,
      calledByPersonId: s.user.personId,
      now,
      refunds,
    });
    // Null is the only failure: the run was not this shop's, and nothing
    // changed. Anything else stopped the repeat, so the notice says what the
    // dates did — a date that was underway still stands (review 2a, D3).
    if (!result) {
      return land(back, "series-error");
    }
    // One line on each date's own log, so a departure that disappeared from the
    // board says who took it and why.
    // Concurrent: a run of a hundred dates is one round trip, not a hundred.
    await Promise.all(
      result.tripIds.map(async (tripOfRun) => {
        try {
          await recordTripActivity(db, {
            shopId: s.user.shopId,
            tripId: tripOfRun,
            actorPersonId: s.user.personId,
            entry: { code: "series_cancelled" },
          });
        } catch (error) {
          log("series.cancel_activity_failed", "error", {
            tripId: tripOfRun,
            errorCode: error instanceof Error ? error.name : "unknown_error",
          });
        }
      }),
    );
    ctx.revalidate(ctx.path("schedule", "board"));
    ctx.revalidate(ctx.path());
    return result.skipped > 0
      ? land(back, "series-cancelled-partly", { extra: { count: result.skipped } })
      : land(back, refunds === "queue" ? "series-cancelled-held" : "series-cancelled", {
          extra: { count: result.divers },
        });
  },
});

/**
 * Stop a series repeating, or start it going again — one switch, both ways.
 *
 * Stopping leaves every date already on the board exactly as it is (they are
 * ordinary trips, some with divers on them) and only closes the cadence, so
 * nothing new is generated. Starting again re-opens it and fills the horizon in
 * the same call, which is also how a shop takes a finite series scheduled
 * before this existed and simply lets it keep going.
 */
const seriesRepeatForm = z.object({ keepRepeating: checkbox("yes") });

export const setSeriesRepeatAction = defineAction({
  gate: tripConfigGate,
  bound: seriesBound,
  input: seriesRepeatForm,
  run: async (ctx, { keepRepeating }, series) => {
    const { tripId, seriesId } = series;
    const back = seriesPath(ctx, tripId);
    const s = ctx.session;
    const result = await setSeriesRepeat(ctx.db, s.user.shopId, seriesId, keepRepeating);
    const notice = !result ? "series-error" : keepRepeating ? "series-repeating" : "series-stopped";
    return land(back, notice);
  },
});

const cadenceSchema = z.object({
  repeatIntervalWeeks: z.coerce.number().int().min(MIN_INTERVAL_WEEKS).max(MAX_INTERVAL_WEEKS),
  // Blank is the answer, not a missing one: it means the run keeps going.
  repeatEndsOn: z.preprocess(
    (value) => (value === "" || value === undefined ? undefined : value),
    z.string().refine(isValidCalendarDate).optional(),
  ),
});

/**
 * Change a running series' cadence — which weekdays, how many weeks apart, and
 * when it ends.
 *
 * Widening (a weekday added, the end date pushed out) fills the horizon in the
 * same call. Narrowing cancels **nothing**: the dates that no longer fit are
 * counted and reported, and taking them off the board is a separate tap
 * (`cancelOffCadenceSeriesAction`). Those are real departures with real divers,
 * and a cadence edit that silently emptied a fortnight of the schedule is the
 * one outcome this whole two-step exists to prevent.
 */
export const updateSeriesCadenceAction = defineAction({
  gate: tripConfigGate,
  bound: seriesBound,
  run: async (ctx, _input, series) => {
    const { tripId, seriesId } = series;
    const back = seriesPath(ctx, tripId);
    const s = ctx.session;
    const parsed = cadenceSchema.safeParse(Object.fromEntries(ctx.form));
    // The weekday chips repeat one field name, which `Object.fromEntries`
    // collapses to the last of them — read off the form itself, as the board's
    // add panel does.
    const weekdays = weekdaySetFrom(ctx.form.getAll("repeatWeekday").map((value) => Number(value)));
    if (!parsed.success || !isValidWeekdaySet(weekdays)) {
      return land(back, "series-error");
    }
    const result = await editSeriesCadence(ctx.db, s.user.shopId, seriesId, {
      intervalWeeks: parsed.data.repeatIntervalWeeks,
      weekdays,
      endsOn: parsed.data.repeatEndsOn ?? null,
    });
    const notice = !result
      ? "series-error"
      : result.offCadence > 0
        ? "series-cadence-narrowed"
        : "series-cadence-saved";
    return land(back, notice);
  },
});

/**
 * The second half of narrowing: take the upcoming dates the new cadence no
 * longer fires on off the public schedule. Cancels, never deletes, so each one
 * is reinstatable from its own trip page. Each goes through the blow-out
 * cascade like the run-wide cancel: its divers are told and, for a caller with
 * the refund right, refunded (H-20261013-cancelling-a-run-refunds,
 * H-20261013-call-off-queues-refunds).
 */
export const cancelOffCadenceSeriesAction = defineAction({
  gate: tripConfigGate,
  bound: seriesBound,
  run: async (ctx, _input, series) => {
    const { tripId, seriesId } = series;
    const back = seriesPath(ctx, tripId);
    const s = ctx.session;
    const db = ctx.db;
    const result = await cancelOffCadenceSeriesTrips(db, {
      shopId: s.user.shopId,
      seriesId,
      calledByPersonId: s.user.personId,
      refunds: (await canPersonRefund(db, s.user.shopId, s.user.personId)) ? "release" : "queue",
    });
    ctx.revalidate(ctx.path("schedule", "board"));
    ctx.revalidate(ctx.path());
    const notice = result.cancelled === 0 ? "series-error" : "series-off-cadence-cancelled";
    return land(back, notice);
  },
});
