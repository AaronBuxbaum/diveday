/**
 * Notification sends — the door. Everything outside this folder imports
 * `@/db/messages/notifications`; the siblings import each other by file.
 *
 * | Sibling | What lives there |
 * | --- | --- |
 * | `send.ts`, `claimed-send.ts` | the one send chokepoint, single and batch, with the shop's sender |
 * | `queue.ts` | the sealed retry queue a failed send lands in |
 * | `drain-checks.ts`, `drainable.ts` | what the drain asks of a queued row before it sends again |
 * | `dispatch.ts` | sending one queued retry |
 * | `drain.ts` | the retry drain |
 * | `delivery.ts` | the delivery record of a tracked send |
 * | `confirmations.ts` | booking confirmations sent and resent |
 */

export { inHandOrRefusedForGood, sendUnderClaim } from "./claimed-send";
export {
  retryBookingConfirmation,
  sendClaimedSeatConfirmation,
  sendCourseSeatConfirmation,
  sendStaffSeatingConfirmation,
} from "./confirmations";
export { recordNotificationDelivery, sendAndRecordNotification } from "./delivery";
export { drainNotificationRetries } from "./drain";

export { UNREADABLE_RETRY_MAX_ATTEMPTS } from "./drainable";
export { notificationProviderForDb } from "./queue";
export { sendNotification, sendNotificationBatch, shopSenderFor } from "./send";
