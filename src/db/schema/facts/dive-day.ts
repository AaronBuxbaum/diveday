import type * as tables from "../dive-day";
import type { TableFactsOf } from "./table-facts";

export const diveDayFacts = {
  rollCallEventsBothSubjects: { retention: "unbounded", export: "file" },
  preDepartureChecklistItems: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  preDepartureCheckEvents: { retention: "unbounded", export: "file" },
  rollCallDeckCounts: { retention: "unbounded", export: "file" },
  diveParticipationNotes: { retention: "unbounded", export: "file" },
  boatSnags: {
    retention: {
      outside:
        "an open problem is current state until it is fixed, and a fixed one is part of the boat's history",
    },
    export: "file",
  },
  bookingArrivalEvents: { retention: "unbounded", export: "file" },
  buddyTeamMembers: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
  },
  buddyTeamEvents: {
    retention: "unbounded",
    export: {
      excluded:
        "how the standing teams got that way; the teams themselves are buddy_teams.csv (ADR 20260804-buddy-teams)",
    },
  },
  tripBlowouts: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: {
      excluded:
        "operational cascade record for a weather cancel; the cancellation itself lives on the trip",
    },
  },
  tripBlowoutDivers: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: { excluded: "per-diver message and rebooking state for a weather cancel" },
  },
  disruptionRecoveryEvents: {
    retention: {
      outside: "part of the cancellation record; follow-up and corrections stay with their parent",
    },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
