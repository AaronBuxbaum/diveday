import type { AppDb } from "@/db/client";
import { countShopTrips } from "@/db/trips/trips";
import { type Landing, land } from "@/features/platform/server-action";
import type { AddOutcome } from "@/features/trips/add-departure";
import { shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import type { TripDetailsResult } from "@/lib/trips/trip-details";

const boardPath = (shopSlug: string) => shopPath(shopSlug, "schedule", "board");

/** The full departure whose demand banner opened the panel: its wait list goes to the new one. */
export function carryFromTripId(formData: FormData): string | undefined {
  const carryFrom = formData.get("carryFrom");
  return typeof carryFrom === "string" ? uuidParam(carryFrom) : undefined;
}

/**
 * Where a staff member lands once the departure is on the board: back on the board, on the week the
 * new departure sails in (`week`), with the departure named in the notice.
 */
export async function landAfterAdd(
  db: AppDb,
  {
    shop,
    shopSlug,
    title,
    added: { tripId, count: createdCount, crewIncomplete, carried },
    formData,
  }: {
    shop: { id: string; isDemo: boolean };
    shopSlug: string;
    title: string;
    added: Extract<AddOutcome, { ok: true }>;
    formData: FormData;
  },
): Promise<Landing<"waitlist-carried">> {
  if (carried?.ok && !crewIncomplete) {
    return land(shopPath(shopSlug, "trips", tripId), "waitlist-carried", {
      extra: { count: carried.carried },
    });
  }
  const back = boardPath(shopSlug);
  const firstBookableMoment =
    !shop.isDemo && (await countShopTrips(db, shop.id)) === Math.max(createdCount, 1);
  if (firstBookableMoment && !crewIncomplete) {
    const home = shopPath(shopSlug);
    const query = new URLSearchParams({ created: title });
    if (createdCount > 1) query.set("series", String(createdCount));
    return land(`${home}?${query.toString()}`);
  }
  const query = new URLSearchParams({
    builder: crewIncomplete ? "added-no-crew" : "added",
    created: title,
  });
  // The form's date, which the add already read and accepted: the new departure's first day.
  const date = formData.get("date");
  if (typeof date === "string" && isValidCalendarDate(date)) query.set("week", date);
  if (createdCount > 1) query.set("series", String(createdCount));
  return land(`${back}?${query.toString()}`);
}

/**
 * Where a refused add lands: the builder notice that names the reason, and the outcome analytics
 * counts it under.
 */
export function addRefusalLanding(refusal: Exclude<TripDetailsResult, { ok: true }>): {
  builder: string;
  outcome: "invalid" | "capacity_above_certificate" | "end_before_start";
} | null {
  switch (refusal.reason) {
    case "capacity_above_certificate":
      return {
        builder: `capacity-above-certificate&count=${refusal.limit}`,
        outcome: "capacity_above_certificate",
      };
    case "end_before_start":
      return { builder: "end-before-start", outcome: "end_before_start" };
    case "days_out_of_order":
      return { builder: "days-out-of-order", outcome: "invalid" };
    case "invalid":
    case "price_required_by_gate":
      return null;
  }
}
