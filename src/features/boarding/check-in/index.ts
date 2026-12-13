/** check-in public contract. Internals are imported only within this module. */
export type { ArrivalElsewhere } from "./arrival-elsewhere.store";
export { readArrivalLookup } from "./arrival-elsewhere.store";
export { counterIsClear, counterTally, isTurnedAwayAtCounter } from "./rules";
export { checkInBooking, listCheckInQueue, undoCheckInBooking } from "./store";
export type {
  ArrivalOfflineRefusal,
  CheckInOutcome,
  CheckInQueueRow,
  UndoCheckInOutcome,
} from "./types";
