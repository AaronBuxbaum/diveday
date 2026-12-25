import type * as tables from "../activity";
import type { TableFactsOf } from "./table-facts";

export const activityFacts = {
  internalNotes: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "delete",
        export: "withheld",
        exportWhy: "staff notes, never shown to a diver, whose free text can name another diver",
      },
      createdByPersonId: { kind: "actor", merge: "leave", why: "who wrote the note" },
      deletedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who deleted the note (issue #3701)",
      },
    },
  },
  activityEvents: {
    retention: "window",
    export: "file",
    people: {
      actorPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who did it — attribution, not diver history",
        erase: "scrub",
        eraseIn: "scrubActivityEvents",
      },
      subjectPersonId: {
        kind: "subject",
        merge: "leave",
        why: "an event trail records who it happened to at the time",
        erase: "scrub",
        eraseIn: "scrubActivityEvents",
        export: "withheld",
        exportWhy:
          "prose written at the time that routinely names other people, on a shared booking or a roll-call line",
      },
    },
  },
  tripChangeEvents: {
    retention: {
      unbounded:
        "The shop activity log reads it as the record of changes. Staff identities resolve live. Chosen over the activity window (ADR 20260813-review-moderation-has-a-floor).",
    },
    export: "file",
    people: {
      actorPersonId: { kind: "actor", merge: "leave", why: "who changed the departure" },
    },
  },
  tripStageEvents: {
    retention: {
      unbounded:
        "A later incident review may need to know when the crew changed a departure's stage; a useful growth window would erase that evidence. Chosen over 30 days.",
    },
    export: "file",
    people: {
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who said where the boat was" },
    },
  },
  diveNotMadeEvents: {
    retention: {
      unbounded:
        "The crew's record that a planned dive was not made, and its undo, is roll-call evidence an incident review reads beside the counts: the record and the undo both stay on the trail.",
    },
    export: { foldedInto: "activity_events.csv: a `dive_not_made` line with who and when" },
    people: {
      recordedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which crew member recorded a planned dive not made, or undid it",
      },
    },
  },
  formDrafts: {
    retention: "window",
    export: {
      excluded:
        "a day-old draft of one staffer's own, never a shop record (ADR 20260906-before-you-ask)",
    },
    people: {
      personId: {
        kind: "actor",
        merge: "leave",
        why: "a staffer's own half-typed form, gone in a day",
      },
    },
  },
  tripReadMarks: {
    retention: "window",
    export: { excluded: "per-staff read state, not portable to another system" },
    people: {
      personId: {
        kind: "crew",
        merge: "refuse",
        erase: "keep",
        export: "withheld",
        exportWhy: "where a staffer had read up to in a shift catch-up; app state, not a record",
      },
    },
  },
  todayReadMarks: {
    retention: "window",
    export: { excluded: "per-staff read state, not portable to another system" },
    people: {
      personId: {
        kind: "crew",
        merge: "refuse",
        erase: "keep",
        export: "withheld",
        exportWhy: "where a staffer had read up to in the day's catch-up; app state, not a record",
      },
    },
  },
  todayReadMarkEvents: {
    retention: { outside: "cascades with the 30-day mark or the event" },
    export: { excluded: "per-staff read state, not portable to another system" },
  },
} satisfies TableFactsOf<typeof tables>;
