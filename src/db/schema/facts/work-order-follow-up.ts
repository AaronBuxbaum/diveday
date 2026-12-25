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
    erasure: {
      kept: "that a ready message or a service reminder went to a diver, on which channel and how it went — a kind, a status and a date. Never the address or the words",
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
    exportWithout: {
      seq: "a database-wide tiebreak whose gaps count other shops' rows",
    },
    erasure: {
      kept: "which order billed which ticket — two ids. The order keeps its own erasure answer, and the ticket's words are redacted",
    },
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
    erasure: {
      kept: "whether a piece's service reminders are off — a timestamp on a piece whose note and serial the erasure clears",
    },
    people: {
      changedByPersonId: { kind: "actor", merge: "leave", why: "who switched a piece's reminders" },
    },
  },
} satisfies TableFactsOf<typeof tables>;
