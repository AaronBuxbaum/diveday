import { describe, expect, it } from "vitest";
import { formatShortDate } from "@/lib/time/format";
import { aRentalFit } from "@/test/diver-profile";
import type { ReadinessRow } from "@/test/readiness-row";
import { aRefusedRelease, aSeatReadiness, aSignedRelease } from "@/test/seat-readiness";
import { entry, seatFacts, waiversOf } from "./roster.test-support";
import type { RosterTrip } from "./roster-model";
import type { ReadinessByBooking } from "./types";

/**
 * `rosterSeat` is the first link of the row's builder chain: one seat's own facts, read off the
 * departure's maps.
 */
function facts(
  rosterEntry = entry("a", "Asha Osei"),
  settled = false,
  readiness: ReadinessByBooking = new Map([["a", aSeatReadiness()]]),
) {
  return seatFacts(rosterEntry, {
    readiness,
    settled,
  });
}

describe("rosterSeat", () => {
  it("has an emergency contact only with both a name and a phone", () => {
    expect(facts().hasEmergencyContact).toBe(true);
    for (const emergencyContactPhone of [null, ""]) {
      expect(facts(entry("a", "Asha Osei", { emergencyContactPhone })).hasEmergencyContact).toBe(
        false,
      );
    }
  });

  it("holds a seat booked under a guess, from the booking's own flag", () => {
    expect(facts().identityUnconfirmed).toBe(false);
    const held = entry("a", "Asha Osei");
    Object.assign(held.booking, { identityUnconfirmedAt: new Date("2026-10-01T12:00:00Z") });
    expect(facts(held, false, new Map()).identityUnconfirmed).toBe(true);
  });

  it("reads a seat booked as Under 18 as a minor needing a guardian, unless a date says otherwise", () => {
    expect(facts().minor).toBe(false);
    const declared = entry("a", "Asha Osei");
    Object.assign(declared.booking, { minorDeclaredAt: new Date("2026-10-01T12:00:00Z") });
    expect(facts(declared).minor).toBe(true);
    expect(facts(declared).requiresGuardian).toBe(true);
    Object.assign(declared.person, { dateOfBirth: "1990-01-01" });
    expect(facts(declared).minor).toBe(false);
    expect(facts(declared).requiresGuardian).toBe(false);
  });

  it("shows the age the booker typed beside Under 18, and a date of birth outranks it", () => {
    const declared = entry("a", "Asha Osei");
    Object.assign(declared.booking, {
      minorDeclaredAt: new Date("2026-10-01T12:00:00Z"),
      declaredAge: 12,
    });
    expect(facts(declared)).toMatchObject({ minor: true, age: 12, requiresGuardian: true });
    expect(facts(entry("a", "Asha Osei")).age).toBeNull();
    Object.assign(declared.person, { dateOfBirth: "1990-01-01" });
    expect(facts(declared).age).not.toBe(12);
  });

  it("carries whether the row is filed under a settled group", () => {
    expect(facts(undefined, true).settledRow).toBe(true);
    expect(facts().settledRow).toBe(false);
  });
});

/**
 * **The roster says what the diver record says**: the word and
 * the desk's next step come from the readiness row's `seatWaiver`.
 */
describe("rosterSeat waiver standing", () => {
  const withRow = (row: ReadinessRow) =>
    facts(entry("a", "Asha Osei"), false, new Map([["a", row]]));

  it("offers a new link on a lapsed release, where it used to offer Send waiver as if none was ever signed", () => {
    const seat = withRow(aSeatReadiness(["waiver_lapsed"]));
    expect(seat.waiverStatus).toBe("lapsed");
    expect(seat.waiverControl).toMatchObject({ label: "Needs signing again", action: "send" });
  });

  it("does not call a minor's solo signature Waiver signed", () => {
    const seat = withRow(aSeatReadiness(["guardian_signature_missing"]));
    expect(seat.waiverControl).toMatchObject({
      label: "Guardian signature missing",
      action: "send",
    });
  });

  it("keeps the refusal's word and gives the desk the fresh release's next step", () => {
    const seat = withRow(
      aSeatReadiness(["medical_not_cleared"], {
        waiver: aRefusedRelease({ supersededAt: new Date("2026-08-23T15:00:00Z") }),
        bookingWaiver: aSignedRelease(),
        ownLapsed: true,
      }),
    );
    expect(seat.waiverStatus).toBe("medical_not_cleared");
    expect(seat.refusalRetired).toBe(true);
    expect(seat.waiverControl).toMatchObject({ action: "send" });
  });

  it("reads the seat's one record when the readiness read left no word", () => {
    const asha = entry("a", "Asha Osei");
    const signed = seatFacts(asha, {
      readiness: new Map(),
      waivers: waiversOf(new Map([["a", aSeatReadiness()]])),
    });
    expect(signed.waiverStatus).toBe("signed");
    expect(signed.waiverControl.action).toBeNull();
    const unread = facts(asha, false, new Map());
    expect(unread.waiverStatus).toBe("none");
    expect(unread.waiverControl.action).toBe("send");
  });
});

describe("rosterSeat's money and course facts", () => {
  const asha = entry("a", "Asha Osei");
  const readiness = new Map([["a", aSeatReadiness()]]);

  it("dates each ticked outline step, with who ticked it when known", () => {
    const at = new Date("2026-08-05T15:00:00Z");
    const day = formatShortDate(at, "en-US", "America/New_York");
    const seat = seatFacts(asha, {
      readiness,
      given: {
        trip: { courseSteps: ["Pool one", "Pool two", "Open water"] },
        rows: {
          courseProgressByPerson: new Map([
            [
              asha.person.id,
              new Map([
                ["Pool one", { at, byName: "Ana" }],
                ["Pool two", { at, byName: null }],
              ]),
            ],
          ]),
        },
      },
    });
    expect(seat.courseProgress).toEqual([
      { title: "Pool one", doneLine: `${day} · Ana` },
      { title: "Pool two", doneLine: day },
      { title: "Open water", doneLine: null },
    ]);
  });

  it("holds materials pending only while the session is open and nobody has ticked them", () => {
    const pending = (trip: Partial<RosterTrip>) =>
      seatFacts(asha, { readiness, given: { trip } }).materialsPending;
    expect(pending({ courseHasMaterials: true, courseMaterialsOpen: true })).toBe(true);
    expect(pending({ courseHasMaterials: true, courseMaterialsOpen: false })).toBe(false);
    expect(pending({ courseHasMaterials: false, courseMaterialsOpen: true })).toBe(false);
  });

  it("says this seat's eLearning code and how many are left", () => {
    const codes = (byBooking: Map<string, string>) =>
      seatFacts(asha, {
        readiness,
        given: { trip: { elearningCodes: { byBooking, left: 3, handedOut: 1 } } },
      }).elearningCode;
    expect(codes(new Map([["a", "PADI-1"]]))).toEqual({ code: "PADI-1", left: 3 });
    expect(codes(new Map())).toEqual({ code: null, left: 3 });
    expect(seatFacts(asha, { readiness }).elearningCode).toBeNull();
  });

  it("reads the Paid mark in the payment's own currency and names who took the money", () => {
    const seat = seatFacts(asha, {
      readiness: new Map([
        ["a", aSeatReadiness([], { paymentStatus: "paid", paymentProvider: "manual" })],
      ]),
      given: {
        rows: {
          paymentMarksByBooking: new Map([
            [
              "a",
              {
                shopCurrency: "usd",
                paymentCurrency: "eur",
                paymentEntryId: "entry-1",
                manualHeldCents: 9500,
                balanceOwedCents: null,
                depositUnrecorded: false,
                seatPriceCents: 9500,
                mark: {
                  amountCents: 9500,
                  currency: "eur",
                  method: "cash",
                  recordedByName: "Ana",
                },
              },
            ],
          ]),
        },
      },
    });
    expect(seat.paymentMark).toMatchObject({
      currency: "eur",
      paymentEntryId: "entry-1",
      manualHeldCents: 9500,
      handMarkRefused: false,
      retry: null,
    });
    expect(seat.paymentSource).toContain("Ana");
    expect(seat.paymentSource).toContain("€95");
  });

  it("withholds what is measured against the matched person until the seat is confirmed", () => {
    const booking = {
      identityUnconfirmedAt: new Date("2026-10-01T12:00:00Z"),
      identityBookedAs: "A. Osei",
    };
    const refused = aSeatReadiness(["medical_review"]);
    const read = (held: boolean) =>
      seatFacts(entry("a", "Asha Osei", { dateOfBirth: "2013-08-28", ...(held ? booking : {}) }), {
        readiness: new Map([["a", refused]]),
        waivers: waiversOf(new Map([["a", refused]])),
        rentalFit: new Map([["a", aRentalFit({ divesDry: true })]]),
      });
    const open = read(false);
    expect(open).toMatchObject({ showsPersonDetail: true, minor: true, age: 13 });
    expect(open.flaggedPrompts.length).toBeGreaterThan(0);
    expect(open.birthday).not.toBeNull();
    expect(open.drysuitCard.status).not.toBe("ok");
    expect(read(true)).toMatchObject({
      showsPersonDetail: false,
      minor: false,
      age: null,
      birthday: null,
      guardian: null,
      flaggedPrompts: [],
      depthText: null,
      drysuitCard: { status: "ok" },
      requiresGuardian: true,
    });
  });
});
