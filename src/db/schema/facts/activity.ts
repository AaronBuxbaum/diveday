import type * as tables from "../activity";
import type { TableFactsOf } from "./table-facts";

export const activityFacts = {
  internalNotes: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
  },
  activityEvents: { retention: "window", export: "file" },
  tripChangeEvents: { retention: "unbounded", export: "file" },
  tripStageEvents: { retention: "unbounded", export: "file" },
  diveNotMadeEvents: {
    retention: "unbounded",
    export: { foldedInto: "activity_events.csv: a `dive_not_made` line with who and when" },
  },
  formDrafts: {
    retention: "window",
    export: {
      excluded:
        "a day-old draft of one staffer's own, never a shop record (ADR 20260906-before-you-ask)",
    },
  },
  tripReadMarks: {
    retention: "window",
    export: { excluded: "per-staff read state, not portable to another system" },
  },
  todayReadMarks: {
    retention: "window",
    export: { excluded: "per-staff read state, not portable to another system" },
  },
  todayReadMarkEvents: {
    retention: { outside: "cascades with the 30-day mark or the event" },
    export: { excluded: "per-staff read state, not portable to another system" },
  },
} satisfies TableFactsOf<typeof tables>;
