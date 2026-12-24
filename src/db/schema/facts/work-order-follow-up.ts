import type * as tables from "../work-order-follow-up";
import type { TableFactsOf } from "./table-facts";

export const workOrderFollowUpFacts = {
  customerGearNotices: {
    retention: {
      outside:
        "read with the ticket or piece it is about; aging out a reminder would re-arm it (ADR 20261008-work-order-follow-up)",
    },
    export: {
      excluded:
        "delivery plumbing; the ticket and the piece export in their own files (ADR 20261008-work-order-follow-up)",
    },
    // Follow the tickets, or the survivor is reminded twice (ADR 20261008-work-order-follow-up).
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "keep",
        eraseWhy: "a kind, a channel, a status and a date; never the address or the words",
        export: "withheld",
        exportWhy:
          "delivery plumbing: a kind, a channel and a status; the ticket and the piece it was about are in the bundle",
      },
      sentByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who pressed Resend on a ready message",
      },
    },
  },
  workOrderBills: {
    retention: {
      outside:
        "read with the ticket it bills, which the shop keeps (ADR 20261008-work-order-follow-up)",
    },
    export: "file",
    people: {
      createdByPersonId: { kind: "actor", merge: "leave", why: "who sent the bill" },
    },
  },
  customerGearReminderSettings: {
    retention: {
      outside:
        "read with the ticket or piece it is about; aging out a reminder would re-arm it (ADR 20261008-work-order-follow-up)",
    },
    export: "file",
    people: {
      changedByPersonId: { kind: "actor", merge: "leave", why: "who switched a piece's reminders" },
    },
  },
} satisfies TableFactsOf<typeof tables>;
