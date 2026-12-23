import { isOneOf } from "@/lib/platform/is-one-of";
import type { TripManifest } from "./manifest-types";
import { isNotBackAboard, type RollCallCheckpoint, rollCallCheckpointOrdinal } from "./manifests";
import { inAfterDivePopulation, type RollCallState } from "./roll-call-population";

/**
 * Who a checkpoint still owes a statement about, for two warnings that never refuse: opening the next
 * after-dive count, and heading in. Divers follow `rollCallCompleteness`; crew follow Today's
 * `inAfterDivePopulation`, so a shop without crew roll call is not warned about crew nobody counts.
 * Passengers, crew and not-back-aboard are counted apart: each is a different next step.
 */
export type CheckpointGap =
  | {
      kind: "unmarked";
      checkpoint: RollCallCheckpoint;
      /** Passengers (divers, snorkelers and riders) with no result here. */
      divers: number;
      /** Crew in the after-dive count with no result here. */
      crew: number;
      /** Passengers and crew recorded not back aboard here. */
      missing: number;
    }
  | {
      /** The last planned dive has no result for anybody after a closed one: likely a dive called off (`homewardCheckpointGap`). */
      kind: "not_counted";
      checkpoint: RollCallCheckpoint;
    };

/** A crew member as a checkpoint reads them; fits the offline `OfflineRollCallResult` too. */
type GapCrewMember = {
  id: string;
  rollCall?: { state: "boarded" | "not_boarded"; implied?: boolean } | undefined;
};
type GapManifest = Pick<TripManifest, "checkpoint"> & {
  summary: Pick<TripManifest["summary"], "awaiting" | "boarded" | "notBackAboard">;
  crew: readonly GapCrewMember[];
};

type NamedResult = {
  /** The stable row identity carried by the real diver manifest. */
  bookingId?: string;
  /** Alternate booking or crew key; a name stands in only for hand-built rows. */
  key?: string;
  fullName: string;
  rollCall?: Parameters<typeof isNotBackAboard>[1];
};

/** A result somebody recorded here; a carried-forward default is not one. */
function recordedState(rollCall: GapCrewMember["rollCall"]): RollCallState {
  if (!rollCall || rollCall.implied) return undefined;
  return rollCall.state;
}

/** The crew `inAfterDivePopulation` counts, by id, across the departure's whole list. */
function crewInAfterDiveCount(manifests: readonly GapManifest[]): Set<string> {
  const dock = manifests.find((manifest) => manifest.checkpoint === "departure");
  const afterDives = manifests.filter((manifest) => manifest.checkpoint !== "departure");
  const ids = new Set(manifests.flatMap((manifest) => manifest.crew.map((member) => member.id)));
  const counted = new Set<string>();
  for (const id of ids) {
    const stateAt = (manifest: GapManifest | undefined) =>
      recordedState(manifest?.crew.find((member) => member.id === id)?.rollCall);
    if (inAfterDivePopulation([stateAt(dock), ...afterDives.map(stateAt)])) counted.add(id);
  }
  return counted;
}

function unmarkedAt(manifest: GapManifest, counted: ReadonlySet<string>): CheckpointGap | null {
  const divers = manifest.summary.awaiting;
  const crew = manifest.crew.filter((member) => !member.rollCall && counted.has(member.id)).length;
  const crewMissing = manifest.crew.filter(
    (member) => member.rollCall && isNotBackAboard(manifest.checkpoint, member.rollCall),
  ).length;
  const missing = manifest.summary.notBackAboard + crewMissing;
  return divers + crew + missing > 0
    ? { kind: "unmarked", checkpoint: manifest.checkpoint, divers, crew, missing }
    : null;
}

/** The people one checkpoint has not accounted for, or null. `manifests` is ordered, dock first. */
export function checkpointGap(
  manifests: readonly GapManifest[],
  checkpoint: RollCallCheckpoint,
): CheckpointGap | null {
  const manifest = manifests.find((each) => each.checkpoint === checkpoint);
  return manifest ? unmarkedAt(manifest, crewInAfterDiveCount(manifests)) : null;
}

/**
 * For each after-dive checkpoint after the first, the previous after-dive checkpoint's gap, keyed by
 * the one being opened. Never the dock: the first after-dive head count is what settles it.
 */
export function previousCheckpointGaps(
  manifests: readonly GapManifest[],
): Map<RollCallCheckpoint, CheckpointGap> {
  const gaps = new Map<RollCallCheckpoint, CheckpointGap>();
  const counted = crewInAfterDiveCount(manifests);
  manifests.forEach((manifest, index) => {
    const before = index > 0 ? manifests[index - 1] : undefined;
    const gap = before && before.checkpoint !== "departure" ? unmarkedAt(before, counted) : null;
    if (gap) gaps.set(manifest.checkpoint, gap);
  });
  return gaps;
}

/**
 * The count to close before the boat heads in: the last after-dive checkpoint's gap, or null. A last
 * dive nobody counted after a closed one is worded as a plan question but stays a `not_counted` warning.
 */
export function homewardCheckpointGap(manifests: readonly GapManifest[]): CheckpointGap | null {
  const last = manifests.at(-1);
  if (!last || last.checkpoint === "departure") return null;
  const counted = crewInAfterDiveCount(manifests);
  const gap = unmarkedAt(last, counted);
  if (!gap) return null;
  const before = manifests.at(-2);
  const nobodyCounted =
    last.summary.boarded + last.summary.notBackAboard === 0 &&
    last.crew.every((member) => recordedState(member.rollCall) === undefined);
  const beforeClosed =
    before !== undefined && before.checkpoint !== "departure" && !unmarkedAt(before, counted);
  return nobodyCounted && beforeClosed ? { kind: "not_counted", checkpoint: last.checkpoint } : gap;
}

/** The dive count a `not_counted` gap suggests: the dives before the uncounted one. */
export function plannedDivesWithout(gap: CheckpointGap): number {
  return rollCallCheckpointOrdinal(gap.checkpoint) - 1;
}

/** The stages that say the diving is over (`TRIP_STAGES`, src/lib/trips/trip-stages.ts). */
const HOMEWARD_STAGES = ["heading_in", "home"] as const;

export function isHomewardStage(stage: string): stage is (typeof HOMEWARD_STAGES)[number] {
  return isOneOf(HOMEWARD_STAGES, stage);
}

/**
 * Counts taken after the one a sheet was printed at: `latest` is the last checkpoint with any result,
 * `names` those whose last result since is not back aboard, `unmarked` divers with no result at
 * `latest`. Null when nothing is unresolved. Divers then crew, manifest order.
 */
export function laterCheckpointMissing(
  manifests: readonly (GapManifest & {
    divers: readonly NamedResult[];
    crew: readonly (GapCrewMember & { fullName: string })[];
  })[],
  printed: RollCallCheckpoint,
): { checkpoint: RollCallCheckpoint; names: string[]; unmarked: number } | null {
  const printedAt = manifests.findIndex((manifest) => manifest.checkpoint === printed);
  if (printedAt < 0) return null;
  const hasResult = (manifest: (typeof manifests)[number]) =>
    manifest.summary.boarded > 0 ||
    manifest.summary.notBackAboard > 0 ||
    manifest.crew.some((member) => recordedState(member.rollCall));
  const latest = manifests.findLast(hasResult);
  if (!latest || manifests.indexOf(latest) <= printedAt) return null;
  const later = manifests.slice(printedAt + 1, manifests.indexOf(latest) + 1);
  const unresolved = (
    people: (manifest: (typeof manifests)[number]) => readonly NamedResult[],
  ): string[] => {
    const last = new Map<string, { fullName: string; missing: boolean }>();
    for (const manifest of later) {
      for (const person of people(manifest)) {
        if (!person.rollCall || person.rollCall.implied) continue;
        last.set(person.bookingId ?? person.key ?? person.fullName, {
          fullName: person.fullName,
          missing: isNotBackAboard(manifest.checkpoint, person.rollCall),
        });
      }
    }
    return [...last.values()].filter((entry) => entry.missing).map((entry) => entry.fullName);
  };
  const names = [
    ...unresolved((manifest) => manifest.divers),
    ...unresolved((manifest) => manifest.crew.map(withKey)),
  ];
  const unmarked = latest.summary.awaiting;
  return names.length > 0 || unmarked > 0
    ? { checkpoint: latest.checkpoint, names, unmarked }
    : null;
}

const withKey = (member: GapCrewMember & { fullName: string }): NamedResult => ({
  key: member.id,
  fullName: member.fullName,
  rollCall: member.rollCall,
});
