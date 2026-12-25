import { describe, expect, it } from "vitest";
import {
  controls,
  type Diver,
  savedCopy,
} from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { offlineDiverFactLines, offlineDiverRowFacts } from "./diver-row-facts";
import { offlineTripView } from "./trip-view";

/** The first seat's row facts after `change` is applied to it. */
function firstRow(change: Partial<Diver>) {
  const copy = savedCopy();
  const manifest = copy.snapshot.manifests[0];
  if (!manifest?.divers[0]) throw new Error("fixture lost its seats");
  Object.assign(manifest.divers[0], change);
  const view = offlineTripView(copy, "departure");
  if (!view?.manifest.divers[0]) throw new Error("fixture lost its view");
  const seat = view.manifest.divers[0];
  const { t, locale } = controls();
  const facts = offlineDiverRowFacts(seat, 0, view, { t, locale });
  return { seat, facts, lines: offlineDiverFactLines(seat, facts, { t, locale }) };
}

const { t, locale } = controls();

describe("offlineDiverRowFacts, who the body is", () => {
  it.each([
    [{}, null],
    [{ participantType: "diver" }, null],
    [{ participantType: "rider", bookedAs: "rider" }, t("manifest.participantType.rider")],
    [
      { participantType: "snorkeler", bookedAs: "snorkeler" },
      t("manifest.participantType.snorkeler"),
    ],
    [
      { participantType: "rider", bookedAs: "diver" },
      t("manifest.participantType.bookedAsDiver.rider"),
    ],
    [
      { participantType: "snorkeler", bookedAs: "diver" },
      t("manifest.participantType.bookedAsDiver.snorkeler"),
    ],
    [
      { participantType: "diver", bookedAs: "rider" },
      t("manifest.participantType.bookedAsNonDiver.rider"),
    ],
    [
      { participantType: "diver", bookedAs: "snorkeler" },
      t("manifest.participantType.bookedAsNonDiver.snorkeler"),
    ],
  ] as const)("ends the status line for %j with %j", (change, word) => {
    const plain = firstRow({}).facts.statusLine;
    expect(firstRow(change).facts.statusLine).toBe(word === null ? plain : `${plain} · ${word}`);
  });

  it("gives every one of those words its own text", () => {
    const words = [
      "manifest.participantType.rider",
      "manifest.participantType.snorkeler",
      "manifest.participantType.bookedAsDiver.rider",
      "manifest.participantType.bookedAsDiver.snorkeler",
      "manifest.participantType.bookedAsNonDiver.rider",
      "manifest.participantType.bookedAsNonDiver.snorkeler",
    ] as const;
    expect(new Set(words.map((key) => t(key))).size).toBe(words.length);
  });
});

describe("offlineDiverFactLines, the paper's gear line", () => {
  const nitrox = t("shared.offlineManifest.sheet.nitroxRequested");

  it("puts nitrox first, then the fit, when the diver asked for it", () => {
    const { gear } = firstRow({ nitroxRequested: true }).lines;
    expect(gear[0]).toBe(nitrox);
    expect(gear).toHaveLength(2);
    expect(gear[1]?.startsWith(t("shared.offlineManifest.single.rentalFit"))).toBe(true);
  });

  it("prints no fit line for nothing recorded, and none at all for a rider", () => {
    expect(firstRow({}).lines.gear).toEqual([]);
    expect(firstRow({ participantType: "rider", nitroxRequested: true }).lines.gear).toEqual([
      nitrox,
    ]);
  });

  it("prints nothing for a seat whose identity is withheld", () => {
    const { lines } = firstRow({ nitroxRequested: true, identityWithheld: true });
    expect(lines).toEqual({ gear: [], medical: [], other: [] });
  });

  it("restates an earlier medical refusal and a referral nobody closed", () => {
    const { medical } = firstRow({
      medicalWarnings: { refusedOn: "2026-05-02", referredOn: "2026-06-03" },
    }).lines;
    expect(medical).toEqual([
      t("manifest.medicalEarlierRefusal", { date: formatCalendarDate("2026-05-02", locale) }),
      t("manifest.medicalReferralUnresolved", { date: formatCalendarDate("2026-06-03", locale) }),
    ]);
  });

  it("restates the training dive", () => {
    const { facts, lines } = firstRow({
      trainingDive: { courseTitle: "Open Water", instructorAboard: true },
    });
    expect(facts.training.fact).toContain("Open Water");
    expect(lines.other).toEqual([facts.training.fact]);
  });

  it("restates a dietary note", () => {
    expect(firstRow({ dietaryNote: "No shellfish" }).lines.other).toEqual([
      `${t("manifest.dietaryNoteLabel")}: No shellfish`,
    ]);
  });
});

describe("offlineDiverRowFacts, readiness at the rail", () => {
  const blocked: Partial<Diver> = {
    readiness: {
      status: "blocked",
      blockers: [{ code: "waiver_not_sent", text: "Waiver not signed" }],
    },
  };

  it("holds a blocked diver at departure and names the blocker", () => {
    const { facts } = firstRow(blocked);
    expect(facts.blockedAtDock).toBe(true);
    expect(facts.showBoardControl).toBe(false);
    expect(facts.statusLine).toContain("Waiver not signed");
  });

  it("lets a ready diver board with no blocker on the line", () => {
    const { facts } = firstRow({});
    expect(facts.blockedAtDock).toBe(false);
    expect(facts.showBoardControl).toBe(true);
    expect(facts.statusLine).not.toContain(t("shared.offlineManifest.single.blockedBadge"));
  });

  /** The first seat's facts against a view whose rail answer is `rail`. */
  function againstRail(change: Partial<Diver>, rail: boolean[]) {
    const copy = savedCopy();
    const manifest = copy.snapshot.manifests[0];
    if (!manifest?.divers[0]) throw new Error("fixture lost its seats");
    Object.assign(manifest.divers[0], change);
    const view = offlineTripView(copy, "departure");
    if (!view?.manifest.divers[0]) throw new Error("fixture lost its view");
    const { t, locale } = controls();
    return offlineDiverRowFacts(
      view.manifest.divers[0],
      0,
      { ...view, blockedAtRail: rail },
      { t, locale },
    );
  }

  it("takes the rail's answer over readiness when there is one", () => {
    expect(againstRail(blocked, [false]).blockedAtDock).toBe(false);
    expect(againstRail({}, [true]).blockedAtDock).toBe(true);
  });

  it("falls back to readiness when the rail has no answer for the seat", () => {
    expect(againstRail(blocked, []).blockedAtDock).toBe(true);
    expect(againstRail({}, []).blockedAtDock).toBe(false);
  });
});

describe("offlineDiverRowFacts, running late", () => {
  const late = { runningLateAt: "2026-08-01T12:50:00.000Z" };
  const lateWord = (statusLine: string) => statusLine.includes("8:50");

  it("says a diver nobody has checked in is running late", () => {
    expect(lateWord(firstRow(late).facts.statusLine)).toBe(true);
  });

  it("drops it once the counter has them", () => {
    expect(lateWord(firstRow({ ...late, checkedIn: true }).facts.statusLine)).toBe(false);
  });
});
