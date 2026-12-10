/** open-seats public contract. Internals are imported only within this module. */

export { openSeatsDebriefText } from "./labels";

export { departuresWithEmptySeats } from "./rules";
export {
  getMonthDeparturesWithEmptySeats,
  getTripOpenSeatsDebrief,
} from "./store";
