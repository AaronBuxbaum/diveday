import { and, eq, or } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { notificationHeldForRehearsal, REHEARSAL_HELD_DELIVERY } from "@/db/demo/rehearsal-holds";
import { emailBounces, notificationDeliveries } from "@/db/schema";
import {
  type Notification,
  type NotificationDelivery,
  WITHHELD_ERROR_CODES,
} from "@/lib/messages/notifications";
import { log } from "@/lib/platform/log";

/**
 * What a send to an address that already bounced for good (or complained)
 * reports. Non-retryable, so it is never queued, and coded, so a delivery row
 * reads "suppressed" rather than an error someone should chase.
 */
const SUPPRESSED_RECIPIENT_DELIVERY = {
  status: "failed",
  retryable: false,
  errorCode: "recipient_suppressed",
} as const satisfies NotificationDelivery;

/** Stored codes for a send held on purpose: nothing was meant to leave, so no one chases it. */
export const HELD_SEND_ERROR_CODES: readonly string[] = [
  ...Object.values(WITHHELD_ERROR_CODES),
  SUPPRESSED_RECIPIENT_DELIVERY.errorCode,
];

/** What an hourly pass leaves alone: a message that went, or one a demo shop's hold kept back. */
export const deliverySettled = or(
  eq(notificationDeliveries.status, "sent"),
  eq(notificationDeliveries.sendErrorCode, WITHHELD_ERROR_CODES.demo_shop),
);

/**
 * Whether SES already told us this address cannot or does not want to be
 * mailed: a Permanent bounce or any complaint, inside the `email_bounces`
 * retention window. SES keeps its own suppression list, but a send to a
 * suppressed address is still a send that comes back as a bounce, so we stop
 * it before the provider is asked.
 */
// no-shop-ok: shared across shops by design (stored photos, bounced addresses)
export async function recipientSuppressed(db: DbExecutor, to: string): Promise<boolean> {
  const recipient = to.trim().toLowerCase();
  if (!recipient) return false;
  const [row] = await db
    .select({ id: emailBounces.id })
    .from(emailBounces)
    .where(
      and(
        eq(emailBounces.recipient, recipient),
        or(
          eq(emailBounces.event, "complaint"),
          and(eq(emailBounces.event, "bounce"), eq(emailBounces.bounceType, "Permanent")),
        ),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * **The one question asked of every outbound email before a provider sees
 * it**: is it held? A rehearsal sends nothing to anyone (ADR
 * 20261012-rehearsal-departures); an address that bounced for good or
 * complained is not mailed again. Null means send.
 */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function notificationHeldBeforeSend(
  db: DbExecutor,
  notification: Notification,
): Promise<NotificationDelivery | null> {
  if (await notificationHeldForRehearsal(db, notification)) return REHEARSAL_HELD_DELIVERY;
  if (await recipientSuppressed(db, notification.to)) {
    // The kind only: the payload carries an address.
    log("notification.held_recipient_suppressed", "info", { kind: notification.kind });
    return SUPPRESSED_RECIPIENT_DELIVERY;
  }
  return null;
}
