import { describe, expect, it } from "vitest";
import type { TripRequirement } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { aTripRequirement } from "@/test/trip-requirement";
import { READINESS_BLOCKERS, type ReadinessBlockerCode, type ReadinessResult } from "./readiness";
import { buildDiverChecklist, REMINDER_ACTION_CODES, reminderReadiness } from "./readiness-summary";

function requirement(overrides: Partial<TripRequirement> = {}): TripRequirement {
  return aTripRequirement({
    shopId: "shop",
    tripId: "trip",
    requiresWaiver: true,
    minimumCertificationLevel: "open_water",
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: true,
    createdAt: nowDate(),
    updatedAt: nowDate(),
    ...overrides,
  });
}

const ready: ReadinessResult = { status: "ready", blockers: [] };

describe("buildDiverChecklist", () => {
  it("says the shop is still setting up when the departure has no requirement on file", () => {
    expect(buildDiverChecklist(null, ready, { participantType: "diver" })).toMatchObject([
      { category: "setup", state: "waiting", detailCode: "setup_generic" },
    ]);
  });

  it("never tells a snorkeler or rider their card is verified, since no card is asked of them", () => {
    for (const type of ["snorkeler", "rider"] as const) {
      const items = buildDiverChecklist(requirement(), ready, { participantType: type });
      expect(items.map((item) => item.category)).toEqual(["waiver", "payment"]);
    }
    expect(
      buildDiverChecklist(requirement(), ready, { participantType: "diver" }).map(
        (i) => i.category,
      ),
    ).toContain("certification");
  });

  it('never tells a free rider "paid up": a stated-free seat has no payment line', () => {
    const free = buildDiverChecklist(requirement(), ready, {
      participantType: "rider",
      statedFree: true,
    });
    expect(free.map((item) => item.category)).toEqual(["waiver"]);
    // A priced rider still owes, and a diver is never waived by the flag.
    expect(
      buildDiverChecklist(requirement(), ready, { participantType: "rider" }).map(
        (i) => i.category,
      ),
    ).toContain("payment");
    expect(
      buildDiverChecklist(requirement(), ready, { participantType: "diver", statedFree: true }).map(
        (i) => i.category,
      ),
    ).toContain("payment");
  });

  it("never says a card is on file when a training mark lowered the card to nothing", () => {
    const lowered = buildDiverChecklist(requirement(), ready, {
      participantType: "diver",
      trainingNoCardAsked: true,
    });
    const card = lowered.find((item) => item.category === "certification");
    expect(card).toMatchObject({ state: "done", detailCode: "certification_training_dive" });
    // Without the lowering the same ready seat still reads as verified, and a snorkeler has no line.
    const plain = buildDiverChecklist(requirement(), ready, { participantType: "diver" });
    expect(plain.find((item) => item.category === "certification")?.detailCode).toBe(
      "certification_done",
    );
    const rider = buildDiverChecklist(requirement(), ready, {
      participantType: "rider",
      trainingNoCardAsked: true,
    });
    expect(rider.map((item) => item.category)).not.toContain("certification");
  });

  it("keeps a certification blocker the engine raised, whoever it is raised for", () => {
    const items = buildDiverChecklist(
      requirement(),
      { status: "blocked", blockers: [{ code: "certification_missing" }] },
      { participantType: "snorkeler" },
    );
    expect(items.map((item) => item.category)).toContain("certification");
  });

  it("shows only the categories this trip requires", () => {
    const items = buildDiverChecklist(
      requirement({ minimumCertificationLevel: null, requiresPayment: false }),
      ready,
      { participantType: "diver" },
    );
    expect(items.map((item) => item.category)).toEqual(["waiver"]);
  });

  it("shows no waiver line on a trip that asks for no waiver", () => {
    const items = buildDiverChecklist(requirement({ requiresWaiver: false }), ready, {
      participantType: "diver",
    });
    expect(items.map((item) => item.category)).toEqual(["certification", "payment"]);
  });

  it("marks a fully ready diver's items done", () => {
    const items = buildDiverChecklist(requirement(), ready, { participantType: "diver" });
    expect(items.every((item) => item.state === "done")).toBe(true);
    expect(items.map((item) => item.category)).toEqual(["waiver", "certification", "payment"]);
  });

  it("routes a pending waiver to the diver as an action and carries the code", () => {
    const items = buildDiverChecklist(
      requirement(),
      {
        status: "blocked",
        blockers: [{ code: "waiver_pending" }],
      },
      { participantType: "diver" },
    );
    const waiver = items.find((item) => item.category === "waiver");
    expect(waiver?.state).toBe("action");
    expect(waiver?.detailCode).toBe("waiver_pending");
    // The code lets the /ready page render the exact "Sign your waiver" action.
    expect(waiver?.code).toBe("waiver_pending");
  });

  it("puts an unconfirmed imported specialty card on the shop, not the diver", () => {
    const items = buildDiverChecklist(
      requirement(),
      {
        status: "blocked",
        blockers: [{ code: "specialty_import_unconfirmed" }],
      },
      { participantType: "diver" },
    );
    const cert = items.find((item) => item.category === "certification");
    // The card is already on file — there is nothing for the diver to send, so
    // this must never read as an action or ask them to chase a card.
    expect(cert?.state).toBe("waiting");
    expect(cert?.detailCode).toBe("specialty_import_unconfirmed");
  });

  it("never claims an email is coming for an unsent waiver", () => {
    const items = buildDiverChecklist(
      requirement(),
      {
        status: "blocked",
        blockers: [{ code: "waiver_not_sent" }],
      },
      { participantType: "diver" },
    );
    const waiver = items.find((item) => item.category === "waiver");
    // Must route to the "hasn't sent yet" line, never the "on its way" one —
    // there's no auto-send, so promising a delivery would be a lie.
    expect(waiver?.detailCode).toBe("waiver_not_sent");
    expect(waiver?.code).toBe("waiver_not_sent");
  });

  it("routes a card pending verification to the shop as waiting, not a diver action", () => {
    const items = buildDiverChecklist(
      requirement(),
      {
        status: "blocked",
        blockers: [{ code: "certification_pending" }],
      },
      { participantType: "diver" },
    );
    const cert = items.find((item) => item.category === "certification");
    expect(cert?.state).toBe("waiting");
  });

  it("does not nag about a medical review the diver cannot clear", () => {
    const items = buildDiverChecklist(
      requirement(),
      {
        status: "blocked",
        blockers: [{ code: "medical_review" }],
      },
      { participantType: "diver" },
    );
    const waiver = items.find((item) => item.category === "waiver");
    expect(waiver?.state).toBe("waiting");
    expect(items.some((item) => item.state === "action")).toBe(false);
  });

  it("lets a diver action outrank a shop-waiting blocker in the same category", () => {
    const items = buildDiverChecklist(
      requirement({ requiresNitrox: true }),
      {
        status: "blocked",
        blockers: [{ code: "certification_pending" }, { code: "nitrox_missing" }],
      },
      { participantType: "diver" },
    );
    const cert = items.find((item) => item.category === "certification");
    expect(cert?.state).toBe("action");
  });

  it("keeps the first blocker of a category unless a diver action beats a shop-waiting one", () => {
    const worst = (codes: ReadinessBlockerCode[]) =>
      buildDiverChecklist(
        requirement(),
        { status: "blocked", blockers: codes.map((code) => ({ code })) },
        { participantType: "diver" },
      ).find((item) => item.category === "waiver")?.code;
    expect(worst(["medical_review", "waiver_pending"])).toBe("waiver_pending");
    expect(worst(["waiver_pending", "medical_review"])).toBe("waiver_pending");
    expect(worst(["waiver_lapsed", "waiver_pending"])).toBe("waiver_lapsed");
    expect(worst(["waiver_not_sent", "medical_review"])).toBe("waiver_not_sent");
  });

  it("surfaces a dive-site-composed cert blocker even when the trip's own cert fields are blank", () => {
    // The trip requires only a waiver; the dive SITE gate (composed by the
    // engine) is what produced the certification blocker. It must still show —
    // otherwise the diver is told "nothing to do" while missing a card.
    const items = buildDiverChecklist(
      requirement({ minimumCertificationLevel: null, requiresPayment: false }),
      {
        status: "blocked",
        blockers: [{ code: "certification_insufficient" }],
      },
      { participantType: "diver" },
    );
    const cert = items.find((item) => item.category === "certification");
    expect(cert).toBeDefined();
    expect(cert?.state).toBe("action");
    expect(cert?.detailCode).toBe("certification_insufficient");
  });

  it("tells a diver short exactly two cards that it's more than one thing", () => {
    const items = buildDiverChecklist(
      requirement({ requiresNitrox: true }),
      {
        status: "blocked",
        blockers: [{ code: "certification_missing" }, { code: "nitrox_missing" }],
      },
      { participantType: "diver" },
    );
    expect(items.find((item) => item.category === "certification")?.detailCode).toBe(
      "certification_multiple_needed",
    );
  });

  it("tells a diver short several cards that it's more than one thing", () => {
    const items = buildDiverChecklist(
      requirement({ requiresNitrox: true }),
      {
        status: "blocked",
        blockers: [
          { code: "certification_missing" },
          { code: "specialty_missing" },
          { code: "nitrox_missing" },
        ],
      },
      { participantType: "diver" },
    );
    const cert = items.find((item) => item.category === "certification");
    expect(cert?.state).toBe("action");
    expect(cert?.detailCode).toBe("certification_multiple_needed");
    // ...and names each of them, so the readiness page can put an entry form
    // under every card rather than clearing them one page-load at a time.
    expect(cert?.actionable.map((blocker) => blocker.code)).toEqual([
      "certification_missing",
      "specialty_missing",
      "nitrox_missing",
    ]);
  });

  it("carries the specialty a blocker names, so the form can ask for the right card", () => {
    const items = buildDiverChecklist(
      requirement({ requiredSpecialties: ["deep", "wreck"] }),
      {
        status: "blocked",
        blockers: [
          { code: "specialty_missing", params: { specialty: "deep" } },
          { code: "specialty_missing", params: { specialty: "wreck" } },
        ],
      },
      { participantType: "diver" },
    );
    const cert = items.find((item) => item.category === "certification");
    expect(cert?.actionable.map((blocker) => blocker.params?.specialty)).toEqual(["deep", "wreck"]);
  });

  it("leaves `actionable` empty for work that is the shop's, not the diver's", () => {
    // A pending card and an unconfirmed import are both "waiting": there is
    // nothing to type, and offering a form would ask a diver to re-send what
    // the shop already holds.
    const items = buildDiverChecklist(
      requirement(),
      {
        status: "blocked",
        blockers: [{ code: "certification_pending" }, { code: "specialty_import_unconfirmed" }],
      },
      { participantType: "diver" },
    );
    const cert = items.find((item) => item.category === "certification");
    expect(cert?.state).toBe("waiting");
    expect(cert?.actionable).toEqual([]);
  });

  it("leaves `actionable` empty on a done item and on a setup hold", () => {
    const done = buildDiverChecklist(requirement(), ready, { participantType: "diver" });
    expect(done.every((item) => item.actionable.length === 0)).toBe(true);

    const unconfigured = buildDiverChecklist(
      null,
      {
        status: "blocked",
        blockers: [{ code: "requirements_not_configured" }],
      },
      { participantType: "diver" },
    );
    expect(unconfigured[0]?.actionable).toEqual([]);
  });

  it("collapses to a single reassuring line when the shop hasn't configured the trip", () => {
    const items = buildDiverChecklist(
      null,
      {
        status: "blocked",
        blockers: [{ code: "requirements_not_configured" }],
      },
      { participantType: "diver" },
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.category).toBe("setup");
    expect(items[0]?.state).toBe("waiting");
  });

  // H-20260724-minimum-age-gate-fail: the age blocker names the real reason, unlike the
  // still-generic identity blocker it used to be word-for-word identical to.
  it("names the real reason for an under-age diver whose identity isn't in question", () => {
    const items = buildDiverChecklist(
      requirement(),
      {
        status: "blocked",
        blockers: [{ code: "under_minimum_age", params: { age: 8, minimumAge: 10 } }],
      },
      { participantType: "diver" },
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.category).toBe("setup");
    // The diver-facing detail line (unlike the staff one) never states the
    // diver's actual age back or asserts they're too young outright — the
    // date on file could simply be wrong — which is why its bundle entry
    // (`ready.checklistDetail.underMinimumAge`) carries no age placeholder at
    // all, structurally rather than by a runtime string check here.
    expect(items[0]?.detailCode).toBe("under_minimum_age");
  });

  it("still shows the generic identity line, not the age reason, when both blockers apply", () => {
    // calculateReadiness always pushes identity_unconfirmed before
    // under_minimum_age (src/lib/boarding/readiness/), and buildDiverChecklist takes
    // the setup bucket's first blocker — this is what keeps the age reason
    // from leaking to a booking whose submitted name doesn't match the one on
    // file, which is the one case H-20260724-one-person-per-email's safeguard can actually catch.
    const items = buildDiverChecklist(
      requirement(),
      {
        status: "blocked",
        blockers: [{ code: "identity_unconfirmed" }, { code: "under_minimum_age" }],
      },
      { participantType: "diver" },
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.detailCode).toBe("identity_unconfirmed");
  });
});

describe("reminderReadiness", () => {
  const from = (result: ReadinessResult) =>
    reminderReadiness(buildDiverChecklist(requirement(), result, { participantType: "diver" }));

  it("names the diver's own outstanding actions as terse imperatives", () => {
    const { outstanding, medicalReview } = from({
      status: "blocked",
      blockers: [{ code: "waiver_pending" }, { code: "payment_due" }],
    });
    expect(outstanding).toEqual(["waiver_pending", "payment_due"]);
    expect(medicalReview).toBe(false);
  });

  it("flags a medical review the diver can't clear without naming a to-do", () => {
    const { outstanding, medicalReview } = from({
      status: "blocked",
      blockers: [{ code: "medical_review" }],
    });
    expect(outstanding).toEqual([]);
    expect(medicalReview).toBe(true);
  });

  it("stays empty for a shop-side (waiting) blocker the diver cannot act on", () => {
    expect(from({ status: "blocked", blockers: [{ code: "certification_pending" }] })).toEqual({
      outstanding: [],
      medicalReview: false,
    });
  });

  it.each<{ blockers: ReadinessBlockerCode[]; outstanding: string[]; medicalReview: boolean }>([
    {
      blockers: ["medical_review", "course_form_unsigned"],
      outstanding: ["course_form_unsigned"],
      medicalReview: true,
    },
    {
      blockers: ["certification_missing", "nitrox_missing"],
      outstanding: ["certification_missing", "nitrox_missing"],
      medicalReview: false,
    },
    {
      blockers: ["certification_self_declared", "nitrox_missing"],
      outstanding: ["certification_self_declared", "nitrox_missing"],
      medicalReview: false,
    },
    {
      blockers: ["course_form_unsigned", "course_form_unsigned"],
      outstanding: ["course_form_unsigned"],
      medicalReview: false,
    },
    { blockers: ["waiver_not_sent"], outstanding: ["waiver_not_sent"], medicalReview: false },
    {
      blockers: ["medical_not_cleared"],
      outstanding: ["medical_not_cleared"],
      medicalReview: false,
    },
  ])("names every blocker of $blockers", ({ blockers, outstanding, medicalReview }) => {
    expect(from({ status: "blocked", blockers: blockers.map((code) => ({ code })) })).toEqual({
      outstanding,
      medicalReview,
    });
  });

  it("can name every blocker that is on the diver, except money already given back", () => {
    const onTheDiver = Object.entries(READINESS_BLOCKERS)
      .filter(([, row]) => row.checklistState === "action")
      .map(([code]) => code);
    const named: readonly string[] = REMINDER_ACTION_CODES;
    expect(onTheDiver.filter((code) => !named.includes(code))).toEqual(["payment_refunded"]);
  });

  it("is empty for a fully-ready diver", () => {
    expect(from(ready)).toEqual({ outstanding: [], medicalReview: false });
  });
});

it("leaves an existing self-declaration with the shop while reminding the diver to bring the card", () => {
  const items = buildDiverChecklist(
    requirement(),
    {
      status: "blocked",
      blockers: [{ code: "certification_self_declared" }],
    },
    { participantType: "diver" },
  );
  expect(items.find((item) => item.category === "certification")).toMatchObject({
    state: "waiting",
    actionable: [],
    code: "certification_self_declared",
  });
  expect(reminderReadiness(items).outstanding).toContain("certification_self_declared");
});
