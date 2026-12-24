// source-read-ok: there when the rule was set
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { NitroxCertification, SpecialtyCertification } from "@/db/schema";
import { keysOf } from "@/lib/platform/typed-record";
import { unionRequirements } from "@/lib/waivers/requirement";
import { aNitroxCertification, aSpecialtyCertification } from "@/test/reviewed-cards";
import { aTripRequirement } from "@/test/trip-requirement";
import { aWaiverRecord } from "@/test/waiver-record";
import {
  aboardBlockerKind,
  calculateReadiness,
  combineSiteRequirements,
  READINESS_BLOCKERS,
} from "./readiness";
import {
  certification,
  deepRequirement,
  diverReadiness,
  nitroxRequirement,
  now,
  paymentRequirement,
  requirement,
  signedWaiver,
} from "./readiness.test-support";

function specialtyCard(overrides: Partial<SpecialtyCertification> = {}): SpecialtyCertification {
  return aSpecialtyCertification({
    specialty: "deep",
    status: "verified",
    ...overrides,
  });
}

function nitroxCard(overrides: Partial<NitroxCertification> = {}): NitroxCertification {
  return aNitroxCertification({ status: "verified", ...overrides });
}

describe("calculateReadiness", () => {
  it.each([
    [
      "no configuration",
      { requirement: null, waiver: signedWaiver, certifications: [certification()] },
      "requirements_not_configured",
    ],
    [
      "missing waiver",
      { requirement, waiver: null, certifications: [certification()] },
      "waiver_not_sent",
    ],
    [
      "medical review",
      {
        requirement,
        waiver: { ...signedWaiver, status: "medical_review" },
        certifications: [certification()],
      },
      "medical_review",
    ],
    [
      "pending certification",
      { requirement, waiver: signedWaiver, certifications: [certification({ status: "pending" })] },
      "certification_pending",
    ],
    [
      "insufficient certification",
      {
        requirement,
        waiver: signedWaiver,
        certifications: [certification({ level: "open_water" })],
      },
      "certification_insufficient",
    ],
  ] as const)("fails closed for %s", (_name, input, code) => {
    expect(diverReadiness({ ...input, timezone: "UTC", now }).blockers).toContainEqual(
      expect.objectContaining({ code }),
    );
  });

  /**
   * **A claim is not a verified certification record, and the diver must be told so.**
   *
   * A self-declaration is `pending`, so it fell into the `certification_pending`
   * branch — which tells the diver on `/ready` *"your certification details are with
   * the shop for verification"* about details the shop has never verified, and (via
   * `CERT_ENTRY_CODES`, which excludes `pending` to avoid a duplicate the unique
   * index would refuse) simultaneously withdrew the form that was their only way
   * to send them. There is no number on a self-declared row, so there was never a
   * duplicate to avoid. A diver who ticked a dropdown was left with no move and
   * arrived at the dock without a verified certification.
   *
   * The gate itself never moved — both codes are blockers — which is exactly why
   * this had to be tested rather than noticed.
   */
  it("does not tell a diver their self-declared level is certification awaiting verification", () => {
    const blockers = diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: signedWaiver,
      certifications: [
        certification({
          status: "pending",
          level: "instructor",
          identifier: null,
          selfDeclaredAt: new Date("2026-07-17T00:00:00.000Z"),
        }),
      ],
      now,
    }).blockers;

    expect(blockers).toContainEqual(
      expect.objectContaining({ code: "certification_self_declared" }),
    );
    expect(blockers).not.toContainEqual(expect.objectContaining({ code: "certification_pending" }));
  });

  /**
   * The other half of the rule above, and a regression: the exclusion is about
   * the **number**, not the stamp.
   *
   * When a diver types their card in on `/ready`, `saveCertificationFromReady`
   * stamps `selfDeclaredAt` — the `security-reviewer` fix that stops a staffer's
   * one-tap promote laundering a typed number into `verified`. That made the row
   * an unsighted self-declaration *carrying an identifier*, which fell to
   * `certification_self_declared` and re-offered the entry form to the diver who
   * had just filled it in. Re-typing the same number is refused by the unique
   * index, so the only move the page offered could not succeed.
   *
   * The gate does not move — both codes are blockers, and the row is still only
   * cleared by a sighting — which is again why this is a test rather than
   * something anyone would notice.
   */
  it("says 'with the shop' about a self-declared card that carries a number", () => {
    const blockers = diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: signedWaiver,
      certifications: [
        certification({
          status: "pending",
          level: "advanced_open_water",
          identifier: "PADI-123456",
          selfDeclaredAt: new Date("2026-07-17T00:00:00.000Z"),
        }),
      ],
      now,
    }).blockers;

    expect(blockers).toContainEqual(expect.objectContaining({ code: "certification_pending" }));
    expect(blockers).not.toContainEqual(
      expect.objectContaining({ code: "certification_self_declared" }),
    );
  });

  it("still says 'with the shop' once a real card is captured beside the claim", () => {
    const blockers = diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: signedWaiver,
      certifications: [
        certification({
          status: "pending",
          level: "instructor",
          identifier: null,
          selfDeclaredAt: new Date("2026-07-17T00:00:00.000Z"),
        }),
        certification({ status: "pending", level: "advanced_open_water" }),
      ],
      now,
    }).blockers;

    // The staff-captured row is the stronger fact and wins the sentence.
    expect(blockers).toContainEqual(expect.objectContaining({ code: "certification_pending" }));
  });

  it("prefers the level the shop has evidence for over a claim", () => {
    const blockers = diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: signedWaiver,
      certifications: [
        certification({ level: "open_water" }),
        certification({
          status: "pending",
          level: "instructor",
          identifier: null,
          selfDeclaredAt: new Date("2026-07-17T00:00:00.000Z"),
        }),
      ],
      now,
    }).blockers;

    expect(blockers).toContainEqual(
      expect.objectContaining({ code: "certification_insufficient" }),
    );
  });

  it("does not tell a diver their nitrox tick is a card awaiting verification", () => {
    const blockers = diverReadiness({
      timezone: "UTC",
      requirement: nitroxRequirement,
      waiver: signedWaiver,
      certifications: [certification()],
      nitroxCertifications: [
        nitroxCard({
          status: "pending",
          identifier: null,
          selfDeclaredAt: new Date("2026-07-17T00:00:00.000Z"),
        }),
      ],
      now,
    }).blockers;

    expect(blockers).toContainEqual(expect.objectContaining({ code: "nitrox_self_declared" }));
    expect(blockers).not.toContainEqual(expect.objectContaining({ code: "nitrox_pending" }));
  });

  it("is ready only with a completed waiver and a verified card at or above the bar", () => {
    expect(
      diverReadiness({
        timezone: "UTC",
        requirement,
        waiver: signedWaiver,
        certifications: [certification()],
        now,
      }),
    ).toEqual({
      status: "ready",
      blockers: [],
    });
  });

  it("blocks a diver whose booking reused an existing person under a mismatched name (H-20260724-one-person-per-email)", () => {
    // Every piece of evidence is satisfied — the only thing wrong is that this
    // booking may be a different human sharing the email. It must not read ready.
    const result = diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: signedWaiver,
      certifications: [certification()],
      identityUnconfirmed: true,
      now,
    });
    expect(result.status).toBe("blocked");
    expect(result.blockers).toContainEqual(
      expect.objectContaining({ code: "identity_unconfirmed" }),
    );
  });

  it("does not raise the identity blocker once the booking is confirmed (or was never flagged)", () => {
    for (const identityUnconfirmed of [false, undefined]) {
      const result = diverReadiness({
        timezone: "UTC",
        requirement,
        waiver: signedWaiver,
        certifications: [certification()],
        identityUnconfirmed,
        now,
      });
      expect(result.status).toBe("ready");
      expect(result.blockers).toEqual([]);
    }
  });

  it("raises under_minimum_age for a diver under the course's minimum on the course date (H-20260724-certification-levels-agency-rules)", () => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: signedWaiver,
      certifications: [certification()],
      courseMinimumAge: 15,
      dateOfBirth: "2012-03-01",
      courseDate: "2026-08-15", // 14 on this date — under 15
      now,
    });
    expect(result.status).toBe("blocked");
    expect(result.blockers).toContainEqual(expect.objectContaining({ code: "under_minimum_age" }));
  });

  it("asks a course's minimum age of its students only, never a snorkeler or rider beside them (#2226)", () => {
    for (const participantType of ["snorkeler", "rider"] as const) {
      const result = calculateReadiness({
        timezone: "UTC",
        requirement,
        waiver: signedWaiver,
        certifications: [],
        participantType,
        courseMinimumAge: 15,
        dateOfBirth: "2012-03-01",
        courseDate: "2026-08-15",
        now,
      });
      expect(result.blockers.map((b) => b.code)).not.toContain("under_minimum_age");
    }
  });

  it("fails open on a missing date of birth or minimum age (H-20260724-certification-levels-agency-rules, option B)", () => {
    for (const input of [
      { courseMinimumAge: 15, dateOfBirth: undefined, courseDate: "2026-08-15" },
      { courseMinimumAge: undefined, dateOfBirth: "2012-03-01", courseDate: "2026-08-15" },
      { courseMinimumAge: 15, dateOfBirth: "2012-03-01", courseDate: undefined },
    ]) {
      const result = diverReadiness({
        timezone: "UTC",
        requirement,
        waiver: aWaiverRecord({ guardianSignedAt: signedWaiver.signedAt }),
        certifications: [certification()],
        ...input,
        now,
      });
      expect(result.status).toBe("ready");
    }
  });

  // H-20260724-minimum-age-gate-fail (docs/architecture/decisions/20260725-checklist-age-disclosure.md):
  // the diver-facing checklist only names the specific age-gate reason when
  // no identity mismatch is also flagged, and it relies on this exact push
  // order — identity_unconfirmed always sorting before under_minimum_age —
  // rather than re-deriving it. `readiness-summary.test.ts` proves the
  // *picking* logic against a hand-built blocker array; this proves the real
  // engine actually produces that order, so a future reordering of the two
  // `blockers.push()` calls below would fail here rather than silently
  // flipping which line a diver sees.
  it("always raises identity_unconfirmed before under_minimum_age when both apply", () => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement,
      waiver: signedWaiver,
      certifications: [certification()],
      identityUnconfirmed: true,
      courseMinimumAge: 15,
      dateOfBirth: "2012-03-01",
      courseDate: "2026-08-15",
      now,
    });
    expect(result.blockers[0]?.code).toBe("identity_unconfirmed");
    expect(result.blockers).toContainEqual(expect.objectContaining({ code: "under_minimum_age" }));
  });

  it.each([
    ["missing specialty card", undefined, "specialty_missing"],
    ["pending specialty card", specialtyCard({ status: "pending" }), "specialty_pending"],
    ["wrong-specialty card", specialtyCard({ specialty: "wreck" }), "specialty_missing"],
    // A specialty authorizes a riskier dive, so a migrated card holds the gate
    // until a staffer confirms it (ADR 20260725-import-specialty-cards) — this
    // is the one place a specialty is stricter than a ladder card, which clears
    // on `verified` alone.
    [
      "imported specialty card nobody has confirmed",
      specialtyCard({ importedAt: new Date("2026-07-20T00:00:00Z"), reviewedAt: null }),
      "specialty_import_unconfirmed",
    ],
    // A `pending` card is a staff capture awaiting review, not an import
    // awaiting a confirm — even if it somehow also carries import provenance.
    [
      "imported specialty card still pending review",
      specialtyCard({
        status: "pending",
        importedAt: new Date("2026-07-20T00:00:00Z"),
        reviewedAt: null,
      }),
      "specialty_pending",
    ],
  ] as const)("fails closed on a required specialty for %s", (_name, card, code) => {
    expect(
      diverReadiness({
        timezone: "UTC",
        requirement: deepRequirement,
        waiver: signedWaiver,
        certifications: [certification()],
        specialtyCertifications: card ? [card] : [],
        now,
      }).blockers,
    ).toContainEqual(expect.objectContaining({ code }));
  });

  it("is ready when a required specialty has a verified card", () => {
    expect(
      diverReadiness({
        timezone: "UTC",
        requirement: deepRequirement,
        waiver: signedWaiver,
        certifications: [certification()],
        specialtyCertifications: [specialtyCard()],
        now,
      }),
    ).toEqual({ status: "ready", blockers: [] });
  });

  it("clears a required specialty once a staffer confirms the imported card", () => {
    expect(
      diverReadiness({
        timezone: "UTC",
        requirement: deepRequirement,
        waiver: signedWaiver,
        certifications: [certification()],
        specialtyCertifications: [
          specialtyCard({
            importedAt: new Date("2026-07-20T00:00:00Z"),
            reviewedAt: new Date("2026-07-21T00:00:00Z"),
          }),
        ],
        now,
      }),
    ).toEqual({ status: "ready", blockers: [] });
  });

  it("still clears on a hand-entered verified card, which never needed confirming", () => {
    // Guards the shape of the imported check: `importedAt` null must not be
    // read as "unconfirmed" for every card a staffer typed in themselves.
    expect(
      diverReadiness({
        timezone: "UTC",
        requirement: deepRequirement,
        waiver: signedWaiver,
        certifications: [certification()],
        specialtyCertifications: [specialtyCard({ importedAt: null, reviewedAt: null })],
        now,
      }),
    ).toEqual({ status: "ready", blockers: [] });
  });

  it("does not let an unconfirmed imported specialty card gate an unrelated trip", () => {
    // The hold is on the specialty requirement, never on boarding: a trip that
    // asks for no specialty is unaffected by a card sitting unconfirmed.
    expect(
      diverReadiness({
        timezone: "UTC",
        requirement,
        waiver: signedWaiver,
        certifications: [certification()],
        specialtyCertifications: [
          specialtyCard({ importedAt: new Date("2026-07-20T00:00:00Z"), reviewedAt: null }),
        ],
        now,
      }),
    ).toEqual({ status: "ready", blockers: [] });
  });

  it("composes the stricter site level over a lax trip level", () => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement: aTripRequirement({ ...requirement, minimumCertificationLevel: "open_water" }),
      siteRequirement: {
        minimumCertificationLevel: "rescue",
        requiredSpecialties: [],
        requiresNitrox: false,
      },
      waiver: signedWaiver,
      certifications: [certification({ level: "advanced_open_water" })],
      now,
    });
    expect(result.status).toBe("blocked");
    expect(result.blockers).toContainEqual(
      expect.objectContaining({ code: "certification_insufficient" }),
    );
  });

  it("unions a site-only specialty the trip did not list", () => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement,
      siteRequirement: {
        minimumCertificationLevel: null,
        requiredSpecialties: ["wreck"],
        requiresNitrox: false,
      },
      waiver: signedWaiver,
      certifications: [certification()],
      specialtyCertifications: [],
      now,
    });
    expect(result.blockers).toContainEqual(expect.objectContaining({ code: "specialty_missing" }));
  });

  it.each([
    ["missing nitrox card", undefined, "nitrox_missing"],
    ["pending nitrox card", nitroxCard({ status: "pending" }), "nitrox_pending"],
  ] as const)("fails closed on a required nitrox card for %s", (_name, card, code) => {
    expect(
      diverReadiness({
        timezone: "UTC",
        requirement: nitroxRequirement,
        waiver: signedWaiver,
        certifications: [certification()],
        nitroxCertifications: card ? [card] : [],
        now,
      }).blockers,
    ).toContainEqual(expect.objectContaining({ code }));
  });

  it("is ready when a required nitrox card is verified", () => {
    expect(
      diverReadiness({
        timezone: "UTC",
        requirement: nitroxRequirement,
        waiver: signedWaiver,
        certifications: [certification()],
        nitroxCertifications: [nitroxCard()],
        now,
      }),
    ).toEqual({ status: "ready", blockers: [] });
  });

  it("requires nitrox when only the site demands it", () => {
    const result = diverReadiness({
      timezone: "UTC",
      requirement,
      siteRequirement: {
        minimumCertificationLevel: null,
        requiredSpecialties: [],
        requiresNitrox: true,
      },
      waiver: signedWaiver,
      certifications: [certification()],
      nitroxCertifications: [],
      now,
    });
    expect(result.blockers).toContainEqual(expect.objectContaining({ code: "nitrox_missing" }));
  });

  it.each([
    ["unpaid", "unpaid"],
    ["absent payment", undefined],
  ] as const)("blocks payment for %s when the trip requires it", (_name, status) => {
    expect(
      diverReadiness({
        timezone: "UTC",
        requirement: paymentRequirement,
        waiver: signedWaiver,
        certifications: [certification()],
        paymentStatus: status,
        now,
      }).blockers,
    ).toContainEqual(expect.objectContaining({ code: "payment_due" }));
  });

  it("blocks payment as refunded, distinct from an outstanding balance, when the trip requires it", () => {
    expect(
      diverReadiness({
        timezone: "UTC",
        requirement: paymentRequirement,
        waiver: signedWaiver,
        certifications: [certification()],
        paymentStatus: "refunded",
        now,
      }).blockers,
    ).toContainEqual(expect.objectContaining({ code: "payment_refunded" }));
  });

  /**
   * `partly_refunded` is in here deliberately, and it is the case worth
   * stating out loud: the commonest partial refund there is happens *after*
   * weather cuts a boat short, and the second commonest hands back a fare
   * while keeping a non-refundable fee. Either way the shop is still holding
   * real money against that seat, exactly as with `deposit_paid`. Had the new
   * status been added to the column without being added here, every diver a
   * shop showed that kindness to would have turned up blocked at the next
   * roll call.
   */
  it.each(["paid", "deposit_paid", "partly_refunded", "waived"] as const)(
    "clears payment when %s",
    (status) => {
      expect(
        diverReadiness({
          timezone: "UTC",
          requirement: paymentRequirement,
          waiver: signedWaiver,
          certifications: [certification()],
          paymentStatus: status,
          now,
        }),
      ).toEqual({ status: "ready", blockers: [] });
    },
  );

  it.each([
    ["deposit_paid", ["payment_due"]],
    ["partly_refunded", ["payment_due"]],
    ["refunded", ["payment_refunded"]],
  ] as const)("blocks %s where only an extra was paid for", (status, codes) => {
    expect(
      diverReadiness({
        timezone: "UTC",
        requirement: paymentRequirement,
        waiver: signedWaiver,
        certifications: [certification()],
        paymentStatus: status,
        paidOnlyExtras: true,
        now,
      }).blockers.map((blocker) => blocker.code),
    ).toEqual(codes);
  });

  it("ignores payment when the trip does not require it", () => {
    expect(
      diverReadiness({
        timezone: "UTC",
        requirement,
        waiver: signedWaiver,
        certifications: [certification()],
        paymentStatus: "unpaid",
        now,
      }),
    ).toEqual({ status: "ready", blockers: [] });
  });
});

describe("unionRequirements — a trip with its site", () => {
  it("takes the stricter level, union of specialties, and OR of nitrox", () => {
    const combined = unionRequirements(
      aTripRequirement({
        minimumCertificationLevel: "open_water",
        requiredSpecialties: ["deep"],
        requiresNitrox: false,
      }),
      {
        minimumCertificationLevel: "advanced_open_water",
        requiredSpecialties: ["deep", "wreck"],
        requiresNitrox: true,
      },
    );
    expect(combined.minimumCertificationLevel).toBe("advanced_open_water");
    expect([...combined.requiredSpecialties].sort()).toEqual(["deep", "wreck"]);
    expect(combined.requiresNitrox).toBe(true);
  });
});

describe("combineSiteRequirements", () => {
  it("is null when the trip visits nothing, or nothing it visits demands anything", () => {
    expect(combineSiteRequirements([])).toBeNull();
    expect(
      combineSiteRequirements([
        { minimumCertificationLevel: null, requiredSpecialties: [], requiresNitrox: false },
        { minimumCertificationLevel: null, requiredSpecialties: [], requiresNitrox: false },
      ]),
    ).toBeNull();
  });

  it("folds every site the trip visits — strictest level, union, OR of nitrox", () => {
    // The two-tank case: dive one is the shallow reef, dive two is the deep
    // wreck. Reading only the first goes quiet on exactly the dive that needed
    // the card.
    const combined = combineSiteRequirements([
      {
        minimumCertificationLevel: "open_water",
        requiredSpecialties: ["deep"],
        requiresNitrox: false,
      },
      {
        minimumCertificationLevel: "advanced_open_water",
        requiredSpecialties: ["wreck"],
        requiresNitrox: true,
      },
    ]);
    expect(combined?.minimumCertificationLevel).toBe("advanced_open_water");
    expect([...(combined?.requiredSpecialties ?? [])].sort()).toEqual(["deep", "wreck"]);
    expect(combined?.requiresNitrox).toBe(true);
  });

  it("does not care which order the sites arrive in", () => {
    const a = {
      minimumCertificationLevel: "rescue",
      requiredSpecialties: ["deep"],
      requiresNitrox: true,
    } as const;
    const b = {
      minimumCertificationLevel: "open_water",
      requiredSpecialties: ["wreck"],
      requiresNitrox: false,
    } as const;
    const forward = combineSiteRequirements([a, b]);
    const backward = combineSiteRequirements([b, a]);
    expect(forward?.minimumCertificationLevel).toBe(backward?.minimumCertificationLevel);
    expect([...(forward?.requiredSpecialties ?? [])].sort()).toEqual(
      [...(backward?.requiredSpecialties ?? [])].sort(),
    );
    expect(forward?.requiresNitrox).toBe(backward?.requiresNitrox);
  });
});

/**
 * **What a blocker aboard a boat is asking of the crew.**
 *
 * `READINESS_BLOCKERS` category answers "which requirement family", which is right for a
 * checklist and wrong at the rail: once a diver is on the boat the gate is
 * behind them and the only question is what happens before *they* get in the
 * water. The card said "the fix is in the list below" to all of it.
 */
describe("aboardBlockerKind", () => {
  it("calls a medical hold a medical hold, though its family is waiver", () => {
    // The distinction the whole thing turns on: `READINESS_BLOCKERS` category files
    // `medical_review` under `waiver` — correctly, that is where the answer was
    // collected — but a waiver nobody signed and a flagged medical answer are
    // opposite situations on a boat.
    expect(READINESS_BLOCKERS.medical_review.category).toBe("waiver");
    expect(aboardBlockerKind([{ code: "medical_review" }])).toBe("medical");
  });

  /**
   * **The four that are not paperwork.** The first cut had one bucket for
   * everything that was neither medical nor certification, called it
   * "paperwork that is still owed", and swept these in: an unsigned waiver is
   * **no medical declaration at all**, `identity_unconfirmed` means the human
   * aboard may not be the human whose cards are on file (H-20260724-one-person-per-email),
   * `readiness_unavailable` is a failed lookup this module refuses to treat as
   * a pass, and `requirements_not_configured` means nobody's cards were
   * checked against anything.
   */
  it.each([
    "waiver_not_sent",
    "waiver_pending",
    "identity_unconfirmed",
    "readiness_unavailable",
    "requirements_not_configured",
  ] as const)("reads %s as unknown, not as office work", (code) => {
    expect(aboardBlockerKind([{ code }])).toBe("unknown");
  });

  it.each([
    ["certification_missing", "certification"],
    ["certification_insufficient", "certification"],
    ["nitrox_missing", "certification"],
    ["specialty_pending", "certification"],
    // An agency hard stop about the diver, not the shop-side "setup" it is
    // filed under for a reason scoped to the public confirmation panel.
    ["under_minimum_age", "certification"],
    ["payment_due", "payment"],
    ["payment_refunded", "payment"],
  ] as const)("reads %s as %s", (code, kind) => {
    expect(aboardBlockerKind([{ code }])).toBe(kind);
  });

  it("says the worst one, because a line has room for one", () => {
    // A diver held on medical review *and* missing a card is a medical hold.
    expect(aboardBlockerKind([{ code: "certification_missing" }, { code: "medical_review" }])).toBe(
      "medical",
    );
    expect(aboardBlockerKind([{ code: "payment_due" }, { code: "certification_missing" }])).toBe(
      "certification",
    );
    expect(aboardBlockerKind([{ code: "payment_due" }, { code: "waiver_pending" }])).toBe(
      "unknown",
    );
  });

  it("is null for a diver with nothing against them", () => {
    expect(aboardBlockerKind([])).toBeNull();
  });

  it("classifies every blocker code, so none can fall through to payment", () => {
    // The map is exhaustive by type, but a code added with the wrong kind would
    // still compile. This pins that nothing lands in `payment` by accident —
    // the bucket that means "does not change what happens in the water".
    const paymentCodes = keysOf(READINESS_BLOCKERS).filter(
      (code) => aboardBlockerKind([{ code }]) === "payment",
    );
    expect(paymentCodes.sort()).toEqual(["payment_due", "payment_refunded"]);
  });
});

/**
 * `identity_unconfirmed` has two raisers — the by-email reuse and the counter's
 * name-match prompt — and `src/db/bookings/bookings/` documents both
 * where it sets the flag. The module that turns the flag into a boarding
 * blocker described only the by-email one, which is the doc a staffer's
 * question ("how did a tap at the counter produce this?") lands on
 * (`dive-domain-expert`, the RFH-07 layer).
 *
 * A text scan over the source, in the spirit of `src/test/db-template.test.ts`:
 * it cannot judge prose, and it fails only when the second door goes unnamed
 * again.
 */
describe("the identity-unconfirmed docblock", () => {
  it("names the one door that raises the flag, and the address that no longer does", async () => {
    const source = await readFile(
      path.join(process.cwd(), "src/lib/boarding/readiness/calculate.ts"),
      "utf8",
    );
    const start = source.indexOf("identityUnconfirmed?: boolean;");
    expect(start).toBeGreaterThan(-1);
    const docblock = source.slice(Math.max(0, start - 1400), start);
    const block = docblock.slice(docblock.lastIndexOf("/**"));
    expect(block).toContain("H-20260724-one-person-per-email");
    // The counter's prompt, and the shared address that gets its own record.
    expect(block).toMatch(/name-match prompt/);
    expect(block).toMatch(/record of their own/);
    // Where each is argued, so this stays a pointer rather than a second copy.
    expect(block).toContain("nameMatchLeavesIdentityInDoubt");
  });
});
