"use server";

import { redirect } from "next/navigation";
import { canPersonConfigureTrips } from "@/db/accounts/authz";
import { recordShopActivity } from "@/db/day/shop-activity";
import { copyWeekFromYearBefore } from "@/db/trips/trips";
import { requireShopSurface } from "@/features/accounts/session";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import { trackEvent } from "@/lib/platform/analytics";
import { shopPath } from "@/lib/platform/staff-notices";
import { calendarDateWeekday, isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

/**
 * **Last year's week, copied onto this empty one** (fifth loop, item 30).
 * Its own file so the builder's actions stay one page; the gate is the
 * builder's own: the slug must be the session's shop (`requireShopSurface`)
 * and the reader must define trips (H-20260724-staff-role-reach), re-checked against live roles.
 * The week must name its Monday; anything else is refused as invalid.
 */
export async function copyLastYearWeekAction(shopSlug: string, formData: FormData) {
  const back = shopPath(shopSlug, "schedule", "board");
  const { session, db, shop } = await requireShopSurface(shopSlug);
  if (!(await canPersonConfigureTrips(db, session.user.shopId, session.user.personId))) {
    redirect(`${back}?builder=not-authorized`);
  }
  const weekStart = String(formData.get("weekStart") ?? "");
  if (!isValidCalendarDate(weekStart) || calendarDateWeekday(weekStart) !== 1) {
    redirect(`${back}?builder=invalid`);
  }
  const outcome = await copyWeekFromYearBefore(db, shop.id, weekStart, shop.timezone, nowDate());
  const here = `${back}?week=${weekStart}`;
  if (!outcome.ok) {
    redirect(`${here}&builder=${outcome.reason.replace(/_/g, "-")}`);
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
  revalidateAndRedirect(back, `${here}&builder=week-copied&count=${outcome.tripIds.length}`);
}
