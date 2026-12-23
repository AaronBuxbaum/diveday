import { describe, expect, it } from "vitest";
import { aTripRequirement } from "@/test/trip-requirement";
import {
  type calculateReadiness,
  certificationRank,
  hasVerifiedCertificationAtLeast,
  higherCertificationLevel,
  needsCardSighting,
  noCertificationStands,
  REQUIRABLE_CERTIFICATION_LEVELS,
  unreviewedCardState,
} from "./readiness";
import {
  certification,
  diverReadiness,
  now,
  requirement,
  signedWaiver,
} from "./readiness.test-support";

/**
 * The shared clearance predicate: course admission (`createBookingRecord`,
 * src/db/bookings/bookings/) and final trip readiness both ask this one question, so
 * a shop can never enrol a diver its own manifest would later block. Tested
 * directly here rather than only through those two callers, because both of
 * them can refuse for half a dozen other reasons — a gate that quietly stopped
 * checking `status` would still look like it was working from the outside.
 *
 * Two things have to hold at once: verified, and at or above the required
 * rung. Anything less is evidence, not clearance.
 */
describe("hasVerifiedCertificationAtLeast", () => {
  it("admits a card on the exact rung the trip demands, and any rung above it", () => {
    expect(
      hasVerifiedCertificationAtLeast(
        [certification({ level: "advanced_open_water" })],
        "advanced_open_water",
      ),
    ).toBe(true);
    expect(
      hasVerifiedCertificationAtLeast([certification({ level: "instructor" })], "open_water"),
    ).toBe(true);
  });

  it("clears on a card verified years ago — a certification does not go stale", () => {
    expect(
      hasVerifiedCertificationAtLeast(
        [
          certification({
            level: "advanced_open_water",
            reviewedAt: new Date("2019-04-02T00:00:00.000Z"),
            createdAt: new Date("2019-04-02T00:00:00.000Z"),
          }),
        ],
        "advanced_open_water",
      ),
    ).toBe(true);
  });

  it("refuses a card below the required rung — the ladder only counts upward", () => {
    expect(
      hasVerifiedCertificationAtLeast(
        [certification({ level: "open_water" })],
        "advanced_open_water",
      ),
    ).toBe(false);
  });

  it("refuses a pending card however senior it is — nobody has checked it yet", () => {
    expect(
      hasVerifiedCertificationAtLeast(
        [certification({ level: "instructor", status: "pending" })],
        "open_water",
      ),
    ).toBe(false);
  });

  it("refuses a diver with no cards at all, rather than reading an empty list as nothing to check", () => {
    expect(hasVerifiedCertificationAtLeast([], "open_water")).toBe(false);
  });

  it("takes the best card on file when a diver holds several", () => {
    // A pending AOW and a verified Open Water is a real record shape; each card
    // is judged on its own, so neither one drags the other down or props it up.
    const cards = [
      certification({ level: "advanced_open_water", status: "pending" }),
      certification({ level: "open_water" }),
    ];
    expect(hasVerifiedCertificationAtLeast(cards, "open_water")).toBe(true);
    expect(hasVerifiedCertificationAtLeast(cards, "advanced_open_water")).toBe(false);
  });
});

/**
 * **What a shop may demand of a paying diver, versus what a person may hold.**
 *
 * Two different sets. The distinction is a named
 * constant rather than a filter at the two `<select>`s, because a filter at one
 * call site is a rule the other call site does not have.
 */
describe("REQUIRABLE_CERTIFICATION_LEVELS", () => {
  it("stops at the top recreational rung", () => {
    expect([...REQUIRABLE_CERTIFICATION_LEVELS]).toEqual([
      "open_water",
      "advanced_open_water",
      "rescue",
    ]);
  });

  it("leaves the professional ratings on the ladder a diver can hold", () => {
    // Crew hold these, `course-ratios.ts` counts them, and an instructor-led
    // session is gated on one being assigned — none of which is a shop telling
    // a customer to hold a working rating to board a charter.
    const requirable = new Set<string>(REQUIRABLE_CERTIFICATION_LEVELS);
    expect(requirable.has("divemaster")).toBe(false);
    expect(requirable.has("instructor")).toBe(false);
    expect(certificationRank("divemaster")).toBeGreaterThan(certificationRank("rescue"));
    expect(certificationRank("instructor")).toBeGreaterThan(certificationRank("divemaster"));
    // And they still clear a requirement they sit above, which is the half
    // that would break silently if the enum had been narrowed instead.
    expect(
      hasVerifiedCertificationAtLeast([certification({ level: "instructor" })], "rescue"),
    ).toBe(true);
  });
});

describe("higherCertificationLevel", () => {
  it("returns the stricter level, ignoring null", () => {
    expect(higherCertificationLevel("open_water", "rescue")).toBe("rescue");
    expect(higherCertificationLevel("instructor", "open_water")).toBe("instructor");
    expect(higherCertificationLevel(null, "open_water")).toBe("open_water");
    expect(higherCertificationLevel("divemaster", null)).toBe("divemaster");
    expect(higherCertificationLevel(null, null)).toBeNull();
  });
});

/**
 * The inverse of the one-tap "Mark certified", behind the undo toast that
 * replaced the "Certification marked verified" banner. Two of its three answers
 * are refusals, and the interesting one is the third.
 */
describe("needsCardSighting for a card an agency check listed", () => {
  it("asks for the card when the page showed no number for it, never when it did", () => {
    const listed = { status: "pending", listedFromCertificationId: "c-1" } as const;
    expect(needsCardSighting({ ...listed, identifier: null })).toBe(true);
    expect(needsCardSighting({ ...listed, identifier: "SDI-2002" })).toBe(false);
    expect(needsCardSighting({ status: "pending", identifier: null })).toBe(false);
  });
});

describe("unreviewedCardState", () => {
  it("returns a staff-captured card to pending and drops the review stamp", () => {
    expect(unreviewedCardState({ status: "verified", reviewedAt: now })).toEqual({
      ok: true,
      status: "pending",
    });
  });

  it("leaves an imported card verified, because the tap only confirmed it", () => {
    // An imported card is valid on arrival (ADR 20260724-import-verified-cards)
    // and the confirm is a nudge, not the thing that cleared it — so undoing
    // the confirm must not take away a certification the import established.
    expect(unreviewedCardState({ status: "verified", reviewedAt: now, importedAt: now })).toEqual({
      ok: true,
      status: "verified",
    });
  });

  it("refuses a card whose review was a sighting", () => {
    // Certifying a self-declaration or a shop-issued specialty rewrites the row
    // from the card in the staffer's hand — agency, number, and for a level
    // card the rung. Those values are gone, so a status-only revert would leave
    // a pending row wearing a sighted number with none of the marks saying a
    // diver typed it: the laundering `selfDeclaredAt` exists to prevent. Those
    // are taken back by deleting the card instead.
    expect(
      unreviewedCardState({ status: "verified", reviewedAt: now, selfDeclaredAt: now }),
    ).toEqual({ ok: false, reason: "sighted_card" });
    expect(
      unreviewedCardState({ status: "verified", reviewedAt: now, issuedByShopAt: now }),
    ).toEqual({ ok: false, reason: "sighted_card" });
  });

  it("refuses a card an agency check listed where the agency numbers each card", () => {
    // SDI numbers each card, so the listed card's number may be the staffer's
    // sighting: a revert cannot tell, and treats it as one.
    const listed = {
      status: "verified",
      reviewedAt: now,
      listedFromCertificationId: "c-1",
    } as const;
    expect(unreviewedCardState({ ...listed, agency: "sdi" })).toEqual({
      ok: false,
      reason: "sighted_card",
    });
    // PADI numbers the diver: the number was borrowed, never sighted.
    expect(unreviewedCardState({ ...listed, agency: "padi" })).toEqual({
      ok: true,
      status: "pending",
    });
  });

  it("refuses a card nobody has reviewed, so a replayed undo cannot un-verify one", () => {
    expect(unreviewedCardState({ status: "pending", reviewedAt: null })).toEqual({
      ok: false,
      reason: "not_reviewed",
    });
  });
});

/**
 * A diver's own "I'm not certified yet", said on
 * `/ready`. It names why the gate is unmet; it never clears it, and anything
 * the shop holds says more than it does.
 */
describe("certification_not_yet", () => {
  const codes = (input: Partial<Parameters<typeof calculateReadiness>[0]>) =>
    diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: signedWaiver,
      certifications: [],
      now,
      ...input,
    }).blockers.map((blocker) => blocker.code);

  it("replaces 'missing' and still blocks", () => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: signedWaiver,
      certifications: [],
      noCertificationDeclared: true,
      now,
    });
    expect(result.status).toBe("blocked");
    expect(result.blockers).toContainEqual({
      code: "certification_not_yet",
      params: { requiredLevel: "advanced_open_water" },
    });
    expect(result.blockers).not.toContainEqual(
      expect.objectContaining({ code: "certification_missing" }),
    );
  });

  it("outranks a bare self-declared level", () => {
    const blockerCodes = codes({
      noCertificationDeclared: true,
      certifications: [
        certification({
          status: "pending",
          identifier: null,
          selfDeclaredAt: new Date("2026-07-17T00:00:00Z"),
        }),
      ],
    });
    expect(blockerCodes).toContain("certification_not_yet");
    expect(blockerCodes).not.toContain("certification_self_declared");
  });

  it("gives way to a card the shop holds, a card under review and a too-low card", () => {
    expect(
      codes({ noCertificationDeclared: true, certifications: [certification()] }),
    ).not.toContain("certification_not_yet");
    expect(
      codes({
        noCertificationDeclared: true,
        certifications: [certification({ status: "pending", identifier: "PADI-1" })],
      }),
    ).toEqual(expect.arrayContaining(["certification_pending"]));
    expect(
      codes({
        noCertificationDeclared: true,
        certifications: [certification({ level: "open_water" })],
      }),
    ).toEqual(expect.arrayContaining(["certification_insufficient"]));
  });

  it("asks nothing of a trip with no certification gate", () => {
    expect(
      codes({
        noCertificationDeclared: true,
        requirement: aTripRequirement({ ...requirement, minimumCertificationLevel: null }),
      }),
    ).not.toContain("certification_not_yet");
  });

  it("stands until a staffer clears it", () => {
    const said = new Date("2026-07-17T00:00:00Z");
    expect(
      noCertificationStands({ noCertificationDeclaredAt: said, noCertificationClearedAt: null }),
    ).toBe(true);
    expect(
      noCertificationStands({ noCertificationDeclaredAt: said, noCertificationClearedAt: said }),
    ).toBe(false);
    expect(
      noCertificationStands({ noCertificationDeclaredAt: null, noCertificationClearedAt: null }),
    ).toBe(false);
  });
});
