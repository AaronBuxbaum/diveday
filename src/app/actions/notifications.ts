"use server";

import { listNotificationDeliveryIssues } from "@/db/messages/notification-deliveries";
import { resendConfirmationWithWaiver } from "@/db/waivers/waiver-join-send";
import { defineAnswer } from "@/features/platform/server-action";
import { operationalWindow } from "@/lib/day/operational-window";
import { trackEvent } from "@/lib/platform/analytics";
import { nowDate } from "@/lib/time/clock";
import type { ResendState } from "./notification-resend-types";

/**
 * One-tap re-send of a failed booking confirmation from the Today queue, so an email-delivery row
 * is a fix, not just a link to the trip. A forged or stale id is a no-op rather than an email to
 * whoever it names. Falls back to a plain form post before hydration.
 */
const MAX_BATCH_RESEND = 50;

export const resendConfirmationAction = defineAnswer({
  gate: "staff",
  takes: "state",
  run: async (ctx): Promise<ResendState> => {
    const { db, shopId, form: formData } = ctx;
    // One booking, or every one a batched Today row stands for.
    const bookingIds = [
      ...new Set(
        formData
          .getAll("bookingId")
          .map((value) => String(value))
          .filter(Boolean),
      ),
    ];
    if (bookingIds.length === 0 || bookingIds.length > MAX_BATCH_RESEND) {
      return { status: "error", reason: "invalid" };
    }

    const { from, to } = operationalWindow(nowDate());
    const failed = new Set(
      (await listNotificationDeliveryIssues(db, shopId, { from, until: to }))
        .filter((issue) => issue.delivery.kind === "booking_confirmation")
        .map((issue) => issue.booking.id),
    );
    const retryable = bookingIds.filter((id) => failed.has(id));
    if (retryable.length === 0) return { status: "error", reason: "invalid" };

    let failure: Exclude<ResendState, { status: "idle" } | { status: "sent" }> | null = null;
    for (const bookingId of retryable) {
      const delivery = await resendConfirmationWithWaiver(db, shopId, bookingId);
      if (delivery?.status === "sent") {
        await trackEvent({ name: "staff_recovery", kind: "confirmation_resent", surface: "today" });
        continue;
      }
      failure ??= {
        status: "error",
        reason: !delivery
          ? "no_email"
          : delivery.status === "not_configured"
            ? "not_configured"
            : "failed",
      };
    }
    // Refresh Today so a now-delivered confirmation drops off the queue.
    ctx.revalidate(ctx.path());

    return failure ?? { status: "sent" };
  },
});
