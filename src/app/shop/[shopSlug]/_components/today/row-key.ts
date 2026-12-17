import type { TodayAction } from "@/features/day/today";

/**
 * **The key a performing row keeps across its own fix landing.** Keyed on the id, the row that was
 * just tapped is a *different* row to React, so its control unmounts and takes `useActionState`
 * with it: on a shop with no email configured that discards the private fallback link the tap just
 * produced, which is the one thing the staffer needed.
 */
export function rowKey(action: TodayAction): string {
  if (action.waiver) return `waiver:${action.waiver.bookingIds.join(",")}`;
  if (action.resend) return `resend:${action.resend.bookingIds.join(",")}`;
  if (action.offer) return `offer:${action.offer.interestId}`;
  if (action.payment?.orderId) return `payment:${action.payment.orderId}`;
  if (action.helpRequest) return `help-request:${action.helpRequest.requestId}`;
  return action.id;
}
