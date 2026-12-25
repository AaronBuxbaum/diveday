import type * as tables from "../dive-day";
import type { TableFactsOf } from "./table-facts";

export const diveDayFacts = {
  rollCallEventsBothSubjects: {
    retention: {
      unbounded:
        "Roll-call marks are evidence for reconstructing a departure. The requested-erasure sweep handles person references and matching denormalized names.",
    },
    export: "file",
    people: {
      crewPersonId: {
        kind: "crew",
        merge: "refuse",
        erase: "scrub",
        eraseIn: "scrubPersonRecord",
        export: "withheld",
        exportWhy:
          "a crew member's own boarding marks, a staff record; a diver's marks are read by their seat",
      },
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who called the roll" },
    },
  },
  preDepartureChecklistItems: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    people: {
      deletedByPersonId: { kind: "actor", merge: "leave", why: "who removed the check" },
    },
  },
  preDepartureCheckEvents: {
    retention: {
      unbounded:
        "Records who confirmed the shop's safety checklist before departure, evidence an incident review may need later (ADR 20260824-pre-departure-safety-check).",
    },
    export: "file",
    people: {
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who ticked the check" },
    },
  },
  rollCallDeckCounts: {
    retention: {
      unbounded:
        "What the crew counted on deck at each checkpoint, beside the per-person roll call it was compared with; an incident review reads the two together.",
    },
    export: "file",
    people: {
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who entered the count on deck" },
    },
  },
  diveParticipationNotes: {
    retention: {
      unbounded:
        "The newest note per seat and dive is what stops a diver's recap and log entry file naming a dive they sat out; pruning the trail would put that dive back on an old record. Its person reference is the staffer who said it.",
    },
    export: "file",
    people: {
      recordedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who said a diver dived or sat out a dive",
      },
    },
  },
  boatSnags: {
    retention: {
      outside:
        "an open problem is current state until it is fixed, and a fixed one is part of the boat's history",
    },
    export: "file",
    people: {
      fixedByPersonId: { kind: "actor", merge: "leave", why: "who said the boat's snag was fixed" },
      notedByPersonId: { kind: "actor", merge: "leave", why: "who wrote the boat's snag" },
      stillThereByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who found the boat's snag still there",
      },
    },
  },
  bookingArrivalEvents: {
    retention: {
      unbounded:
        "Desk arrivals are evidence for reconstructing a departure. The requested-erasure sweep handles person references and matching denormalized names.",
    },
    export: "file",
    people: {
      recordedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who checked the diver in at the counter",
      },
    },
  },
  buddyTeamMembers: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    people: {
      crewPersonId: {
        kind: "crew",
        merge: "leave",
        why: "a crew member on a team, refused as a staff record",
        erase: "keep",
        export: "own",
      },
      pairedByPersonId: { kind: "actor", merge: "leave", why: "who built the team" },
    },
  },
  buddyTeamEvents: {
    retention: {
      unbounded:
        "Buddy pairings are evidence for reconstructing a departure. The requested-erasure sweep handles person references and matching denormalized names (ADR 20260804-buddy-teams).",
    },
    export: {
      excluded:
        "how the standing teams got that way; the teams themselves are buddy_teams.csv (ADR 20260804-buddy-teams)",
    },
    people: {
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who recorded the team change" },
    },
  },
  tripBlowouts: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: {
      excluded:
        "operational cascade record for a weather cancel; the cancellation itself lives on the trip",
    },
    people: {
      calledByPersonId: { kind: "actor", merge: "leave", why: "who called the blow-out" },
    },
  },
  tripBlowoutDivers: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: { excluded: "per-diver message and rebooking state for a weather cancel" },
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "keep",
        eraseWhy:
          "that a re-book was offered, by id; the address it went to is on the notification rows, which are redacted",
        export: "withheld",
        exportWhy:
          "a weather cancel's message and rebooking state; the canceled seat is in bookings.csv",
      },
    },
  },
  disruptionRecoveryEvents: {
    retention: {
      outside: "part of the cancellation record; follow-up and corrections stay with their parent",
    },
    export: "file",
    people: {
      actorPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who recorded recovery follow-up; names resolve live and erasure anonymizes the actor",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
