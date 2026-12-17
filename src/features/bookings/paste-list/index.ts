/** Paste a list onto one departure: `read.ts` reads rows into people, `store.ts` seats each on their own booking. */
export {
  PASTE_CHOICE_FIELD,
  PASTE_LIST_MAX_ROWS,
  type PastedPerson,
  type PastedSkip,
  type PasteListRefusal,
  readPastedList,
} from "./read";
export {
  matchPastedPeople,
  PASTE_NEW_PERSON,
  type PasteCandidate,
  type PastedSeatOutcome,
  seatPastedList,
} from "./store";
