"use server";

import { z } from "zod";
import { canPersonConfigureTrips } from "@/db/accounts/authz";
import { recordShopActivity } from "@/db/day/shop-activity";
import { copyWeekFromYearBefore } from "@/db/trips/trips";
import { text } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { trackEvent } from "@/lib/platform/analytics";
import { calendarDateWeekday, isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

/**
 * **Last year's week, copied onto this empty one**.
 * Its own file so the builder's actions stay one page; the gate is the
 * builder's own: the reader must define trips (H-20260724-staff-role-reach),
 * re-checked against live roles. The week must name its Monday; anything else
 * is refused as invalid.
 */
export const copyLastYearWeekAction = defineAction({
  gate: "staff",
  input: z.object({ weekStart: text() }),
  run: async (ctx, { weekStart }) => {
    const { session, db } = ctx;
    const shop = await ctx.shop();
    const back = ctx.path("schedule", "board");
    if (!(await canPersonConfigureTrips(db, ctx.shopId, ctx.personId))) {
      return land(`${back}?builder=not-authorized`);
    }
    if (!isValidCalendarDate(weekStart) || calendarDateWeekday(weekStart) !== 1) {
      return land(`${back}?builder=invalid`);
    }
    const outcome = await copyWeekFromYearBefore(db, shop.id, weekStart, shop.timezone, nowDate());
    const here = `${back}?week=${weekStart}`;
    if (!outcome.ok) {
      return land(`${here}&builder=${outcome.reason.replace(/_/g, "-")}`);
    }
    // Each copy is logged as the builder's own copy is, one line per departure.
    await Promise.all(
      outcome.tripIds.map((tripId) =>
        recordShopActivity(db, {
          shopId: shop.id,
          actorPersonId: session.user.personId,
          write: { code: "departure_copied", tripId },
        }),
      ),
    );
    await trackEvent({ name: "schedule_builder_action", action: "copy", outcome: "ok" });
    return land(`${here}&builder=week-copied&count=${outcome.tripIds.length}`);
  },
});
