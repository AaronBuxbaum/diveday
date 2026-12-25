import type * as tables from "../work-orders";
import type { TableFactsOf } from "./table-facts";

export const workOrdersFacts = {
  customerGearItems: {
    retention: {
      outside:
        "the bench's history of a piece of gear, read as part of a record the shop still has",
    },
    export: "file",
    erasure: "swept",
    // The diver's own gear and its service tickets move with them (ADR 20261008-gear-work-orders).
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubBench",
        export: "own",
      },
      deletedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who removed the piece from the record",
      },
    },
  },
  workOrders: {
    retention: {
      outside:
        "the bench's history of a piece of gear, read as part of a record the shop still has",
    },
    export: "file",
    erasure: "swept",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubBench",
        export: "own",
      },
      deletedByPersonId: { kind: "actor", merge: "leave", why: "who deleted the ticket" },
      outcomeRecordedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which technician recorded the work done",
      },
      technicianPersonId: {
        kind: "crew",
        merge: "leave",
        why: "which technician is working it — a staff assignment",
        erase: "keep",
        eraseWhy:
          "the technician who worked the ticket, a staff pointer; the ticket's diver is erased through `person_id`",
        export: "withheld",
        exportWhy: "the technician working a ticket; the diver's tickets are read by their own id",
      },
    },
  },
  workOrderItems: {
    retention: {
      outside:
        "the bench's history of a piece of gear, read as part of a record the shop still has",
    },
    export: "file",
    erasure: {
      kept: "which of a diver's pieces one service ticket covered — two ids. Both ends are erased where they are stored: the piece's note and serial clear, the ticket's words are redacted",
    },
  },
  workOrderLines: {
    retention: {
      outside:
        "the bench's history of a piece of gear, read as part of a record the shop still has",
    },
    export: "file",
    erasure: "swept",
  },
  workOrderEvents: {
    retention: {
      outside:
        "the bench's history of a piece of gear, read as part of a record the shop still has",
    },
    export: "file",
    exportWithout: {
      seq: "a database-wide tiebreak whose gaps count other shops' rows",
    },
    erasure: {
      kept: "a ticket's status trail: which status it moved to, when, and the staffer who moved it. No diver column and no free text",
    },
    people: {
      actorPersonId: { kind: "actor", merge: "leave", why: "who moved the ticket" },
      technicianPersonId: {
        kind: "crew",
        merge: "leave",
        why: "which technician the ticket was handed to",
        erase: "keep",
        export: "withheld",
        exportWhy:
          "the technician a ticket was handed to; the diver's tickets are read by their own id",
      },
    },
  },
  workOrderCare: {
    retention: {
      outside:
        "the bench's history of a piece of gear, read as part of a record the shop still has",
    },
    export: "file",
    erasure: {
      kept: "a ticket's Work done record: which check, passed or failed, the day performed and the next due date — a care code, two dates and a boolean about equipment, no words",
    },
  },
} satisfies TableFactsOf<typeof tables>;
