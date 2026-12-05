/**
 * Blow-outs — the door. Everything outside this folder imports `@/db/trips/blowouts`;
 * the siblings import each other by file.
 *
 * | Sibling | What lives there |
 * | --- | --- |
 * | `call.ts` | calling a departure or a whole day off, and sending what it owes the divers |
 * | `reads.ts` | the blow-out pages and the weather calls in a window |
 */

/** Who may call a whole day off: the day blow-out page's gate (`requireShopSurface`'s `allow`). */
export { canPersonCallDayBlowout } from "@/db/accounts/authz";
export {
  type BlowoutRefundMode,
  type CallBlowoutInput,
  type CallBlowoutOutcome,
  callDayBlowout,
  callTripBlowout,
  type DayBlowoutInput,
  type DayBlowoutResult,
  resumeTripBlowout,
  type SendSummary,
} from "./call";
export {
  type BlowoutDiverState,
  type DayBlowoutDepartureRow,
  getBlowoutPage,
  getDayBlowoutPage,
  getTripBlowout,
  listDayBlowoutDepartures,
  readTripBlowout,
  type TripBlowoutRecord,
  tripBlowoutCause,
  type WeatherCalls,
  weatherCallsInWindow,
} from "./reads";
