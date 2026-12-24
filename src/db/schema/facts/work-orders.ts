import type * as tables from "../work-orders";
import type { TableFactsOf } from "./table-facts";

export const workOrdersFacts = {
  customerGearItems: {
    retention: {
      outside:
        "the bench's history of a piece of gear, read as part of a record the shop still has",
    },
    export: "file",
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
  },
  workOrderLines: {
    retention: {
      outside:
        "the bench's history of a piece of gear, read as part of a record the shop still has",
    },
    export: "file",
  },
  workOrderEvents: {
    retention: {
      outside:
        "the bench's history of a piece of gear, read as part of a record the shop still has",
    },
    export: "file",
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
  },
} satisfies TableFactsOf<typeof tables>;
