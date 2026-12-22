import type { PersonColumn } from "./person-columns";

export const MONEY_ACTOR_COLUMNS = [
  {
    table: "payment_operation_intents",
    column: "marked_handled_by_person_id",
    kind: "actor",
    merge: "leave",
    why: "which staffer marked held money handled",
  },
  {
    table: "booking_payment_events",
    column: "recorded_by_person_id",
    kind: "actor",
    merge: "leave",
    why: "who marked the payment by hand",
  },
] as const satisfies readonly PersonColumn[];
