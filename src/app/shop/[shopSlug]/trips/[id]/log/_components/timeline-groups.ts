import type { RollCallCheckpoint } from "@/lib/boarding/roll-call";
import type { IncidentTimelineEntry } from "@/lib/safety/incident-export-document";

/** A diver's or crew member's roll-call mark, the only kind a checkpoint group holds. */
export type RollCallTimelineEntry = Extract<IncidentTimelineEntry, { kind: "diver" | "crew" }>;

/** One line under a checkpoint heading. */
type TimelineGroupLine = {
  /** Where the entry sits in the timeline as read: a stable key, never a reorder. */
  order: number;
  entry: RollCallTimelineEntry;
  ownStamp: string | null;
  ownRecorder: string | null;
};

export type TimelineGroup =
  | {
      kind: "checkpoint";
      order: number;
      checkpoint: RollCallCheckpoint;
      /** The first mark's stamp: when this run of marks began. */
      stamp: string;
      /** The recorder who made most of the run's marks; the earliest wins a tie. */
      recordedByName: string;
      lines: TimelineGroupLine[];
    }
  | { kind: "single"; order: number; entry: IncidentTimelineEntry; stamp: string };

function isRollCall(entry: IncidentTimelineEntry): entry is RollCallTimelineEntry {
  return entry.kind === "diver" || entry.kind === "crew";
}

/** The name heard most often in a run, the earliest of equals. */
function mostFrequentRecorder(entries: readonly RollCallTimelineEntry[]): string {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.recordedByName, (counts.get(entry.recordedByName) ?? 0) + 1);
  }
  let best = entries[0]?.recordedByName ?? "";
  for (const entry of entries) {
    if ((counts.get(entry.recordedByName) ?? 0) > (counts.get(best) ?? 0)) {
      best = entry.recordedByName;
    }
  }
  return best;
}

/**
 * **The roll-call timeline, grouped for reading and nothing else**. The data is the append-only
 * list it always was; this only decides where a heading goes. `stamp` is the caller's formatting of
 * a time at the precision the page prints, so "the same time as the heading" means "prints the
 * same".
 */
export function groupTimeline(
  entries: readonly IncidentTimelineEntry[],
  stamp: (occurredAt: string) => string,
): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  let run: { order: number; entry: RollCallTimelineEntry }[] = [];
  const closeRun = () => {
    const [first] = run;
    if (!first) return;
    const headingStamp = stamp(first.entry.occurredAt);
    const recordedByName = mostFrequentRecorder(run.map(({ entry }) => entry));
    groups.push({
      kind: "checkpoint",
      order: first.order,
      checkpoint: first.entry.checkpoint,
      stamp: headingStamp,
      recordedByName,
      lines: run.map(({ order, entry }) => {
        const own = stamp(entry.occurredAt);
        return {
          order,
          entry,
          ownStamp: own === headingStamp ? null : own,
          ownRecorder: entry.recordedByName === recordedByName ? null : entry.recordedByName,
        };
      }),
    });
    run = [];
  };
  entries.forEach((entry, order) => {
    if (isRollCall(entry)) {
      const [first] = run;
      if (first && first.entry.checkpoint !== entry.checkpoint) closeRun();
      run.push({ order, entry });
      return;
    }
    closeRun();
    groups.push({ kind: "single", order, entry, stamp: stamp(entry.occurredAt) });
  });
  closeRun();
  return groups;
}

/** Every entry the groups hold, in order: the test that grouping dropped nothing. */
export function entriesOf(groups: readonly TimelineGroup[]): IncidentTimelineEntry[] {
  return groups.flatMap((group) =>
    group.kind === "single" ? [group.entry] : group.lines.map((line) => line.entry),
  );
}
