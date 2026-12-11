/** email-events public contract. */

export { parseSesInboundNotification } from "./inbound";
export type { SesBounceReport } from "./rules";
export {
  parseSesEventData,
  sesBookkeeperOutcomesFromData,
  sesBounceReportsFromData,
  sesEmailEventFromData,
} from "./rules";
