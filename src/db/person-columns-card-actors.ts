import type { PersonColumn } from "./person-columns";

/**
 * **Who did something to a card** (`person-columns.ts`, `kind: "actor"`): the staff who entered,
 * sighted, confirmed, sent on, checked or removed it. Attribution, so a merge leaves each on the
 * id it had and an erasure keeps it.
 */
export const CARD_ACTOR_COLUMNS = [
  {
    table: "cards",
    column: "junior_status_verified_by_person_id",
    kind: "actor",
    merge: "leave",
    why: "the staff member who sighted the card",
  },
  {
    table: "cards",
    column: "agency_check_verdict_by_person_id",
    kind: "actor",
    merge: "leave",
    why: "the staff member whose browser ran the last agency check",
  },
  {
    table: "cards",
    column: "deleted_by_person_id",
    kind: "actor",
    merge: "leave",
    why: "who removed the card",
  },
  {
    table: "cards",
    column: "issued_by_person_id",
    kind: "actor",
    merge: "leave",
    why: "who entered the card",
  },
  {
    table: "cards",
    column: "processed_by_person_id",
    kind: "actor",
    merge: "leave",
    why: "who told the agency about the card",
  },
  {
    table: "cards",
    column: "reviewed_by_person_id",
    kind: "actor",
    merge: "leave",
    why: "who confirmed the card",
  },
] as const satisfies readonly PersonColumn[];
