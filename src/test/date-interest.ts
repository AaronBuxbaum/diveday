import type { DateInterestInReach, DateInterestRow } from "@/db/bookings/interest-dates";

export function aDateInterest(overrides: Partial<DateInterestRow> = {}): DateInterestRow {
  return {
    id: "interest-1",
    courseId: null,
    courseTitle: null,
    interest: "night dive",
    personId: null,
    name: "Eli Moss",
    email: "eli@example.com",
    phone: null,
    experienceLevel: null,
    timing: null,
    preferredDate: "2026-10-24",
    alternateDate: null,
    dateFlexible: false,
    partySize: 1,
    message: null,
    askedAt: new Date("2026-10-03T14:00:00Z"),
    closedAt: null,
    closedAs: null,
    charter: false,
    charterQuoteCents: null,
    charterQuoteCurrency: null,
    charterQuotedAt: null,
    replyUnsettled: false,
    ...overrides,
  };
}

export function aDateInterestInReach(
  overrides: Partial<DateInterestInReach> = {},
): DateInterestInReach {
  return {
    ...aDateInterest(overrides),
    match: "preferred",
    departureInterestId: null,
    offeredAt: null,
    ...overrides,
  };
}
