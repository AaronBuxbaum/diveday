import type { ReadinessBlocker } from "@/lib/boarding/readiness";
import type { RollCallCheckpoint } from "@/lib/boarding/roll-call";
import type { CountedAboardBlocked } from "@/lib/boarding/roll-call-readiness";
import type { TurnAwayReason } from "@/lib/boarding/turn-away";
import type {
  IncidentCrewEntry,
  IncidentExecutedDive,
  IncidentRosterEntry,
  IncidentTimelineEntry,
  IncidentTurnedAwayEntry,
} from "@/lib/safety/incident-export-document";

/**
 * How it went (glossary): the owner's short account of one departure, from records, never the clock.
 * - Head counts per checkpoint, divers and crew never summed. After a dive "no result" names everyone
 *   aboard at an earlier count, even when nobody started this one.
 * - Sorted before boarding: fixes made during the departure no later than the dock mark; unknown without
 *   a dock count. Counted-aboard-while-blocked reads the snapshot the boarding event kept.
 * - Waivers by state. Held seats are left out: the record would be the matched person's.
 * Codes and data only.
 */

type HowItWentFixKind = "waiver" | "card" | "rentalFit";

type HowItWentFix = { kind: HowItWentFixKind; at: string };

export type HowItWentCount = {
  checkpoint: RollCallCheckpoint;
  dive: number;
  site: string | null;
  /** False when nobody has a settled mark here. */
  taken: boolean;
  divers: number;
  crew: number;
  notBack: string[];
  /** Disagreeing or awaiting review: counted neither way. */
  unsettled: string[];
  /** Expected here: everyone after a taken dock count, or aboard at an earlier count. */
  notRecorded: string[];
  ashore: string[];
  recovered: { name: string; notBackAt: string; backAt: string }[];
  at: string | null;
  by: string | null;
};

export type HowItWent = {
  counts: HowItWentCount[];
  /** Null without a dock count: unknown. */
  sorted: { name: string; fixes: HowItWentFix[] }[] | null;
  turnedAway: { name: string; reason: TurnAwayReason | null; thenBoarded?: true }[];
  boardedBlocked: { name: string; dive: number; blockers: ReadinessBlocker[] }[];
  waivers: {
    ahead: number;
    during: { name: string; at: string; paper: boolean }[];
    after: { name: string; at: string }[];
    doctorPending: string[];
    doctorDeclined: string[];
    notSigned: string[];
    /** Held for an identity review: their waiver is not shown. */
    held: number;
  };
};

export type HowItWentInput = {
  checkpoints: readonly RollCallCheckpoint[];
  roster: readonly IncidentRosterEntry[];
  crew: readonly IncidentCrewEntry[];
  turnedAway: readonly (IncidentTurnedAwayEntry & { thenBoarded?: true })[];
  executedDives: readonly Pick<IncidentExecutedDive, "diveNumber" | "actualSiteName">[];
  timeline: readonly IncidentTimelineEntry[];
  countedAboardBlocked: ReadonlyMap<string, CountedAboardBlocked>;
  unsettled: ReadonlyMap<string, ReadonlySet<string>>;
  fitStatedAt: ReadonlyMap<string, Date | null>;
  /** In the shop's zone: first day's start to last day's end. */
  span: { from: Date; to: Date };
};

/** Recorded watching a paper signature (`src/lib/waivers/signatures.ts`). */
const isPaper = (method: string | null) => method?.startsWith("in_person_attested") ?? false;

const ms = (at: string | Date) => new Date(at).getTime();

function diveOf(checkpoint: string): number {
  if (checkpoint === "departure") return 0;
  return Number(checkpoint.slice("after_dive_".length));
}

type Person = {
  key: string;
  name: string;
  crew: boolean;
  results: IncidentRosterEntry["rollCall"];
};

function countAt(
  input: HowItWentInput,
  people: readonly Person[],
  checkpoint: RollCallCheckpoint,
  index: number,
): HowItWentCount {
  const dive = diveOf(checkpoint);
  const unsettledHere = input.unsettled.get(checkpoint) ?? new Set<string>();
  let divers = 0;
  let crew = 0;
  const notBack: string[] = [];
  const unsettled: string[] = [];
  const awaiting: Person[] = [];
  const ashore: string[] = [];
  let latest: { at: string; by: string | null } | null = null;
  for (const person of people) {
    const result = person.results.find((entry) => entry.checkpoint === checkpoint);
    const label = result?.label ?? "awaiting";
    if (unsettledHere.has(person.key)) {
      unsettled.push(person.name);
      continue;
    }
    if (label === "awaiting") {
      awaiting.push(person);
      continue;
    }
    if (result?.occurredAt && (!latest || result.occurredAt > latest.at)) {
      latest = { at: result.occurredAt, by: result.recordedByName };
    }
    if (label === "boarded") {
      if (person.crew) crew += 1;
      else divers += 1;
    } else if (label === "not_back_aboard") {
      notBack.push(person.name);
    } else if (label === "not_boarded" && dive === 0) {
      ashore.push(person.name);
    }
  }
  const taken = latest !== null;
  // At the dock everyone once the count began; after a dive everyone an earlier count recorded aboard.
  const notRecorded = awaiting
    .filter((person) =>
      dive === 0
        ? taken
        : taken ||
          person.results
            .slice(0, index)
            .some((entry) => entry.label === "boarded" || entry.label === "not_back_aboard"),
    )
    .map((person) => person.name);
  const recovered: HowItWentCount["recovered"] = [];
  if (dive > 0) {
    const marks = input.timeline.filter(
      (entry): entry is Extract<IncidentTimelineEntry, { kind: "diver" | "crew" }> =>
        (entry.kind === "diver" || entry.kind === "crew") && entry.checkpoint === checkpoint,
    );
    for (const [position, mark] of marks.entries()) {
      if (mark.action !== "not_boarded") continue;
      const back = marks
        .slice(position + 1)
        .find((later) => later.subjectName === mark.subjectName && later.action === "boarded");
      if (back) {
        recovered.push({
          name: mark.subjectName,
          notBackAt: mark.occurredAt,
          backAt: back.occurredAt,
        });
      }
    }
  }
  return {
    checkpoint,
    dive,
    site:
      dive === 0
        ? null
        : (input.executedDives.find((row) => row.diveNumber === dive)?.actualSiteName ?? null),
    taken,
    divers,
    crew,
    notBack,
    unsettled,
    notRecorded,
    ashore,
    recovered,
    at: latest?.at ?? null,
    by: latest?.by ?? null,
  };
}

function sortedBeforeBoarding(input: HowItWentInput, dockTaken: boolean): HowItWent["sorted"] {
  if (!dockTaken) return null;
  const { span } = input;
  const sorted: NonNullable<HowItWent["sorted"]> = [];
  for (const diver of input.roster) {
    if (diver.identityWithheld) continue;
    if ((input.unsettled.get("departure") ?? new Set()).has(diver.bookingId)) continue;
    const dock = diver.rollCall.find((result) => result.checkpoint === "departure");
    if (dock?.label !== "boarded" || !dock.occurredAt) continue;
    const boardedAt = ms(dock.occurredAt);
    const before = (at: string | Date | null | undefined): at is string | Date =>
      !!at && ms(at) >= span.from.getTime() && ms(at) <= boardedAt;
    const fixes: HowItWentFix[] = [];
    if (diver.waiver?.state === "complete" && before(diver.waiver.signedAt)) {
      fixes.push({ kind: "waiver", at: diver.waiver.signedAt as string });
    }
    const cards = diver.certificationsAtCapture ?? diver.certifications;
    const cardAt = cards
      .filter((card) => card.status === "verified" && before(card.reviewedAt))
      .map((card) => card.reviewedAt as string)
      .sort()[0];
    if (cardAt) fixes.push({ kind: "card", at: cardAt });
    const fit = input.fitStatedAt.get(diver.bookingId);
    if (before(fit)) fixes.push({ kind: "rentalFit", at: (fit as Date).toISOString() });
    if (fixes.length > 0) {
      fixes.sort((a, b) => a.at.localeCompare(b.at));
      sorted.push({ name: diver.fullName, fixes });
    }
  }
  return sorted;
}

function waiversOf(input: HowItWentInput): HowItWent["waivers"] {
  const { span } = input;
  const waivers: HowItWent["waivers"] = {
    ahead: 0,
    during: [],
    after: [],
    doctorPending: [],
    doctorDeclined: [],
    notSigned: [],
    held: 0,
  };
  for (const diver of input.roster) {
    if (diver.identityWithheld) {
      waivers.held += 1;
      continue;
    }
    const waiver = diver.waiver;
    if (waiver?.state === "medical_review") waivers.doctorPending.push(diver.fullName);
    else if (waiver?.state === "medical_not_cleared") waivers.doctorDeclined.push(diver.fullName);
    else if (waiver?.state !== "complete" || !waiver.signedAt)
      waivers.notSigned.push(diver.fullName);
    else if (ms(waiver.signedAt) < span.from.getTime()) waivers.ahead += 1;
    else if (ms(waiver.signedAt) < span.to.getTime()) {
      waivers.during.push({
        name: diver.fullName,
        at: waiver.signedAt,
        paper: isPaper(waiver.signatureMethod),
      });
    } else waivers.after.push({ name: diver.fullName, at: waiver.signedAt });
  }
  waivers.during.sort((a, b) => a.at.localeCompare(b.at));
  waivers.after.sort((a, b) => a.at.localeCompare(b.at));
  return waivers;
}

export function howItWent(input: HowItWentInput): HowItWent {
  const people: Person[] = [
    ...input.roster.map((diver) => ({
      key: diver.bookingId,
      name: diver.fullName,
      crew: false,
      results: diver.rollCall,
    })),
    ...input.crew.map((member) => ({
      key: member.fullName,
      name: member.fullName,
      crew: true,
      results: member.rollCall,
    })),
  ];
  const counts = input.checkpoints.map((checkpoint, index) =>
    countAt(input, people, checkpoint, index),
  );
  const dockTaken = counts.find((count) => count.dive === 0)?.taken ?? false;

  const boardedBlocked: HowItWent["boardedBlocked"] = [];
  for (const diver of input.roster) {
    const blocked = input.countedAboardBlocked.get(diver.bookingId);
    if (!blocked) continue;
    boardedBlocked.push({
      name: diver.fullName,
      dive: diveOf(blocked.checkpoint),
      blockers: blocked.blockers,
    });
  }

  return {
    counts,
    sorted: sortedBeforeBoarding(input, dockTaken),
    turnedAway: input.turnedAway.map((seat) => ({
      name: seat.fullName,
      reason: seat.reason,
      ...(seat.thenBoarded ? { thenBoarded: true as const } : {}),
    })),
    boardedBlocked,
    waivers: waiversOf(input),
  };
}

/**
 * Everyone the desk turned away. A seat the crew later boarded is `booked` again, so `refused` (from the
 * activity trail) names it as turned away, then boarded.
 */
export function seatsTurnedAway(
  logged: readonly IncidentTurnedAwayEntry[],
  roster: readonly IncidentRosterEntry[],
  seats: readonly {
    bookingId: string;
    turnedAway?: boolean;
    turnedAwayReason?: TurnAwayReason | null;
  }[],
  refused: ReadonlyMap<string, { reason: TurnAwayReason | null; at: Date }> = new Map(),
): (IncidentTurnedAwayEntry & { thenBoarded?: true })[] {
  const named = new Set(logged.map((seat) => seat.bookingId));
  const now = new Map<string, TurnAwayReason | null>();
  for (const seat of seats) {
    if (seat.turnedAway && !named.has(seat.bookingId)) {
      now.set(seat.bookingId, seat.turnedAwayReason ?? now.get(seat.bookingId) ?? null);
    }
  }
  const out: (IncidentTurnedAwayEntry & { thenBoarded?: true })[] = [...logged];
  for (const diver of roster) {
    if (now.has(diver.bookingId)) {
      out.push({
        bookingId: diver.bookingId,
        fullName: diver.fullName,
        reason: now.get(diver.bookingId) ?? null,
      });
    } else if (
      !named.has(diver.bookingId) &&
      refused.has(diver.bookingId) &&
      diver.rollCall.some(
        (result) =>
          result.label === "boarded" &&
          result.occurredAt !== null &&
          new Date(result.occurredAt) >= (refused.get(diver.bookingId)?.at ?? new Date(0)),
      )
    ) {
      out.push({
        bookingId: diver.bookingId,
        fullName: diver.fullName,
        reason: refused.get(diver.bookingId)?.reason ?? null,
        thenBoarded: true,
      });
    }
  }
  return out;
}
