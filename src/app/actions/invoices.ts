"use server";

import { z } from "zod";
import { resendOrderInvoice } from "@/db/money/orders";
import { defineAnswer } from "@/features/platform/server-action";
import { trackEvent } from "@/lib/platform/analytics";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import type { InvoiceResendState } from "./invoice-resend-types";

const resendForm = z.object({ orderId: z.string().default("") });

/**
 * One-tap re-send of an already-invoiced Stripe payment from the Today queue,
 * so a `payment_due` row is a fix, not just a link to the roster. Only ever
 * resends an existing open invoice — never creates a new one, so a shop that
 * paused or disconnected Stripe can't be tricked into re-invoicing through a
 * stale form. Shop and order ownership are re-checked server-side on every
 * call; the caller only supplies an order id. Falls back to a plain form post
 * before hydration.
 */
export const resendInvoiceAction = defineAnswer({
  gate: "staff",
  takes: "state",
  input: resendForm,
  invalid: (): InvoiceResendState => ({ status: "error", reason: "not_found" }),
  run: async (ctx, { orderId }): Promise<InvoiceResendState> => {
    if (!orderId) return { status: "error", reason: "not_found" };
    // An invoice is an email to the diver; bound how many one staff member can
    // resend in an hour (`RATE_LIMITS.staffSendByActor`).
    const sendAllowed = await checkRateLimit(
      rateLimitKey("staff-send", "invoice", ctx.personId),
      RATE_LIMITS.staffSendByActor,
    );
    if (!sendAllowed.allowed) return { status: "error", reason: "rate_limited" };

    const outcome = await resendOrderInvoice(ctx.db, ctx.shopId, orderId);
    // Refresh Today so a resent invoice's row reflects the attempt.
    ctx.revalidate(ctx.path());

    if (outcome.status === "sent") {
      await trackEvent({ name: "staff_recovery", kind: "invoice_resent", surface: "today" });
      return { status: "sent" };
    }
    return { status: "error", reason: outcome.status };
  },
});
