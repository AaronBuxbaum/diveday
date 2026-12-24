import type { DepartureInterestRow } from "@/db/bookings/interests";
import type { interests } from "@/db/schema";

const MADE_AT = new Date("2026-06-01T12:00:00Z");

/**
 * A diver-asked departure interest as a test inserts one: the wait-list row the
 * public form writes. Pass `askedBy: "shop"` for cold outreach, or any column
 * the test is about.
 */
export function departureInterest(
  row: Pick<typeof interests.$inferInsert, "shopId" | "tripId" | "personId"> &
    Partial<typeof interests.$inferInsert>,
): typeof interests.$inferInsert {
  return { scope: "departure", askedBy: "diver", partySize: 1, ...row };
}

export type DepartureInterestOverrides = {
  interest?: Partial<DepartureInterestRow["interest"]>;
  person?: Partial<NonNullable<DepartureInterestRow["person"]>> | null;
};

export function aDepartureInterest(
  overrides: DepartureInterestOverrides = {},
): DepartureInterestRow {
  const person =
    overrides.person === null
      ? null
      : { id: "person-1", fullName: "Priya Sharma", email: null, ...overrides.person };
  return {
    interest: {
      id: "interest-1",
      shopId: "shop-1",
      scope: "departure",
      askedBy: "diver",
      parentInterestId: null,
      personId: person?.id ?? null,
      name: null,
      email: null,
      phone: null,
      tripId: "trip-1",
      courseId: null,
      interest: null,
      preferredDate: null,
      alternateDate: null,
      dateFlexible: false,
      experienceLevel: null,
      timing: null,
      message: null,
      availableFrom: null,
      availableUntil: null,
      partySize: 1,
      askedAt: MADE_AT,
      createdByPersonId: null,
      offeredAt: null,
      emailedAt: null,
      promoId: null,
      dealOfferedAt: null,
      charter: false,
      charterQuoteCents: null,
      charterQuoteCurrency: null,
      charterQuotedAt: null,
      charterQuotedByPersonId: null,
      closedAt: null,
      closedAs: null,
      ...overrides.interest,
    },
    person,
  };
}
