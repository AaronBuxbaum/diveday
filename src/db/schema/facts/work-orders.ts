import type * as tables from "../work-orders";
import type { TableFactsOf } from "./table-facts";

export const workOrdersFacts = {
  customerGearItems: {
    retention: {
      outside:
        "the bench's history of a piece of gear, read as part of a record the shop still has",
    },
    export: "file",
  },
  workOrders: {
    retention: {
      outside:
        "the bench's history of a piece of gear, read as part of a record the shop still has",
    },
    export: "file",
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
  },
  workOrderCare: {
    retention: {
      outside:
        "the bench's history of a piece of gear, read as part of a record the shop still has",
    },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
