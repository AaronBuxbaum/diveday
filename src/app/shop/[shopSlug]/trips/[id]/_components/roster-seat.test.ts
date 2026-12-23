import { describe, expect, it } from "vitest";
import type { ReadinessRow } from "@/test/readiness-row";
import { aRefusedRelease, aSeatReadiness, aSignedRelease } from "@/test/seat-readiness";
import { entry, seatFacts, waiversOf } from "./roster.test-support";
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
