/** check-in public contract. Internals are imported only within this module. */
export type { ArrivalElsewhere } from "./arrival-elsewhere.store";
export { readArrivalLookup } from "./arrival-elsewhere.store";
export { counterIsClear, counterTally, isTurnedAwayAtCounter } from "./rules";
export type {
  ArrivalOfflineRefusal,
  CheckInOutcome,
  CheckInQueueRow,
  UndoCheckInOutcome,
} from "./store";
export { checkInBooking, listCheckInQueue, undoCheckInBooking } from "./store";
