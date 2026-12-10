/** booking-handoff public contract. Internals are imported only within this module. */

export type { KnownDiverFact } from "./rules";
export { handoffHref } from "./rules";
export type { KnownDiver } from "./store";
export {
  consumeBookingHandoff,
  issueBookingHandoff,
  offerBookingHandoffByEmail,
  readKnownDiver,
  readKnownPerson,
} from "./store";
