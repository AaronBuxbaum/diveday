import type * as tables from "../trips";
import type { TableFactsOf } from "./table-facts";

export const tripsFacts = {
  tripSeries: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    erasure: {
      outside:
        "the cadence a repeating departure is generated from. Its instances are ordinary `trips` rows; a title that mentions an erased diver stays (owner, 2026-11-01)",
    },
  },
  tripSeriesSkips: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    exportWithout: {
      id: "a surrogate id that says nothing its other columns do not",
    },
    erasure: {
      outside: "a date the shop took out of that cadence, so the nightly roll does not put it back",
    },
  },
  tripsWithDeleted: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    exportWithout: {
      recapAutoSendPaused: "this installation's send state",
      recapAutoSendAt: "this installation's send state",
      rollCallAlertedAt: "this installation's send state; the roll call travels in its own file",
      rollCallShoreAlertedAt:
        "this installation's send state; the roll call travels in its own file",
      howItWentSentAt: "this installation's send state",
      revision:
        "how often this installation re-issued its calendar events; a re-imported trip has a new id and no subscriber",
      offlineMeetingGeneration:
        "this database's own authority over offline marks, meaningless in a restored one",
      diversToldStartsAt:
        "a notice still owed to divers after a move; a re-imported departure has told nobody anything",
      diversToldMeetingPoint:
        "a notice still owed to divers after a move; a re-imported departure has told nobody anything",
      backOnUntoldAt:
        "a notice still owed to divers after a called-off departure is back on; a re-imported departure has told nobody anything",
      isRehearsal:
        "a rehearsal is never exported, so it would read false on every row (ADR 20261012-rehearsal-departures)",
    },
    erasure: {
      kept: "the shop's departure: schedule, price, conditions, arrival notes and private teaching focus. Its person key names the staff note author, not a diver; a mention in staff prose stays (owner, 2026-11-01)",
    },
    people: {
      courseTeachingNoteByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "instructor attribution on a departure, not a diver record",
        export: "withheld",
      },
    },
  },
  tripScheduleDays: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    exportWithout: {
      id: "a surrogate id that says nothing its other columns do not",
    },
    erasure: { kept: "the meeting windows of one departure: timestamps only, no person" },
  },
  tripDives: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    exportWithout: {
      id: "a surrogate id that says nothing its other columns do not",
    },
    erasure: { kept: "the dives inside a departure, by site and order" },
  },
  executedDives: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    erasure: {
      kept: "what the crew recorded about a dive that ran — depth, time, conditions, and why the plan changed",
    },
    people: {
      deletedByPersonId: { kind: "actor", merge: "leave", why: "who deleted the logged dive" },
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who logged the dive" },
    },
  },
  tripRequirements: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    erasure: {
      kept: "the gates one departure asks of every diver (waiver, level, specialties, nitrox, payment): the shop's rule, never a diver's data",
    },
  },
} satisfies TableFactsOf<typeof tables>;
