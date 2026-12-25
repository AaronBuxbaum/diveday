import { describe, expect, it } from "vitest";
import type { DateInterestRow } from "@/db/bookings/interest-dates";
import { staffTranslator } from "@/i18n/staff-messages";
import { adviseRequestDays, type RequestDay } from "./request-day-advice";

const t = staffTranslator("en-US");
const SHOP = { crewScheduleEnabled: true, diversPerDivemaster: 6 };
const SHAPE = {
  hulls: [{ id: "b-1", name: "Mantis One", capacity: 12 }],
  diversPerDivemaster: 6,
};

const REQUEST: DateInterestRow = {
  id: "8f000000-1111-4222-8333-444444444444",
  courseId: null,
  courseTitle: null,
  interest: "A two-tank on the wrecks",
  personId: null,
  name: "Tomás Ferreira",
  email: "tomas.ferreira@example.com",
  phone: null,
  experienceLevel: "certified",
  timing: null,
  preferredDate: "2027-03-06",
  alternateDate: null,
  dateFlexible: false,
  partySize: 2,
  message: null,
  askedAt: new Date("2027-02-20T14:00:00.000Z"),
  closedAt: null,
  closedAs: null,
  charter: false,
  charterQuoteCents: null,
  charterQuoteCurrency: null,
  charterQuotedAt: null,
  replyUnsettled: false,
};

const day = (date: string, partySize: number): RequestDay => ({
  date,
  entries: [{ request: { ...REQUEST, partySize }, match: "preferred", homeDate: date }],
  groupCount: 1,
});

describe("adviseRequestDays", () => {
  it("says the same hull and crew once, and again when it changes", () => {
    const days = adviseRequestDays(
      [day("2027-03-06", 2), day("2027-03-07", 2), day("2027-03-08", 8), day("2027-03-09", 2)],
      SHOP,
      SHAPE,
      t,
    );
    expect(days.map(({ advice }) => advice.length > 0)).toEqual([true, false, true, true]);
    expect(days.map(({ estimatedDivers }) => estimatedDivers)).toEqual([2, 2, 8, 2]);
  });

  it("repeats a warning on every day that carries it", () => {
    const days = adviseRequestDays([day("2027-03-06", 20), day("2027-03-07", 20)], SHOP, SHAPE, t);
    for (const { advice } of days) {
      expect(advice.some((line) => line.tone === "warning")).toBe(true);
    }
  });
});
