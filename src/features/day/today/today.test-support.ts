import { shopClock } from "@/features/day/shop-clock";
import { staffTranslator } from "@/i18n/staff-messages";
import type { SpineDeparture } from "./day-spine";

export const NOW = new Date("2026-07-20T14:00:00Z");
export const hoursFromNow = (hours: number) => new Date(NOW.getTime() + hours * 60 * 60 * 1000);

/**
 * **The day spine files work; it never re-detects it** (ADR
 * 20260827-clearwater-surface-language, decision 4). Everything below asks the
 * same question: given a queue `getTodayWork` already produced and ranked, does
 * every row land where the design says, and does nothing appear twice?
 */
export function departure(overrides: Partial<SpineDeparture> = {}): SpineDeparture {
  return {
    tripId: "t1",
    title: "Two-Tank Reef",
    startsAt: hoursFromNow(2),
    endsAt: hoursFromNow(5),
    siteName: "Molasses Reef",
    courseTitle: null,
    boatName: "Mantis II",
    priceCents: 9500,
    capacity: 12,
    booked: 10,
    rosterSize: overrides.booked ?? 10,
    boarded: 0,
    blocked: 0,
    crew: [{ fullName: "Keiko Tanaka" }],
    crewAccountedFor: true,
    crewReason: null,
    rehearsal: false,
    ...overrides,
    sellableCapacity: overrides.sellableCapacity ?? overrides.capacity ?? 12,
  };
}

export const boat = (tripId: string, label = "Reef") => ({ tripId, label });

export function unfilteredToday(shop: { id: string; slug: string; timezone: string }, now?: Date) {
  return {
    shopId: shop.id,
    shopSlug: shop.slug,
    clock: shopClock(shop, now),
    personId: undefined,
    t: staffTranslator("en-US"),
  };
}
