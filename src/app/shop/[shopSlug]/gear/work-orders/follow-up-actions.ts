"use server";

import { z } from "zod";
import { canPersonManageOrders } from "@/db/accounts/authz";
import { counterPaymentActivity, recordShopActivity } from "@/db/day/shop-activity";
import type { WorkOrderLine } from "@/db/schema";
import {
  billWorkOrder,
  recordWorkOrderCounterPayment,
  sendWorkOrderReadyNotice,
  setCustomerGearReminders,
} from "@/features/gear/work-order-follow-up";
import { getWorkOrderDetail } from "@/features/gear/work-order-reads";
import { single } from "@/features/platform/form-parse";
import { type ActionContext, defineAction, land } from "@/features/platform/server-action";
import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { billLinesForWorkOrder } from "@/lib/gear/work-order-follow-up";
import { workOrderQuantityInput } from "@/lib/gear/work-orders";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { BENCH_GATE } from "./bench-gate";

/**
 * The bench's follow-up acts (ADR 20261008-work-order-follow-up): resend the
 * ready message, send the bill, and switch a piece's service reminders.
 *
 * Tenancy is the session's shop in every call, never a form field. The
 * automatic ready message is not here: it rides the status move itself
 * (`announceReady` in `./_lib/announce-ready.ts`).
 */

const orderSchema = z.object({ workOrderId: single(z.uuid()) });
const paymentSchema = orderSchema.extend({
  collection: single(z.enum(["cash", "card_machine"])),
});

function ticket({ path }: ActionContext, workOrderId: string): string {
  return path("gear", "work-orders", workOrderId);
}

/** A malformed post lands on the board. */
function onBoard({ path }: ActionContext) {
  return land(path("gear", "work-orders"), "invalid");
}

/**
 * The ticket a bill is made from, in the shop's day and language; null for a
 * ticket that is gone.
 */
async function billableTicket(ctx: ActionContext, workOrderId: string) {
  const shop = await ctx.shop();
  const detail = await getWorkOrderDetail(ctx.db, shop.id, workOrderId, {
    todayLocal: calendarDateInTimezone(nowDate(), shop.timezone),
  });
  if (!detail || detail.workOrder.deletedAt) return null;
  const t = staffTranslator(await requestLocale(shop.defaultLocale));
  return {
    detail,
    description: t("benchFollowUp.bill.description", { number: detail.workOrder.number }),
    lineItems: benchLineItems(detail.lines),
  };
}

/**
 * The ticket's live parts and labor as order lines. The words are the shop's,
 * in the shop's language: the order freezes them (`NewOrderLineItem.description`).
 */
function benchLineItems(lines: readonly WorkOrderLine[]) {
  return billLinesForWorkOrder(lines.filter((line) => line.deletedAt === null)).map(
    ({ fractionalQuantityHundredths, ...line }) => ({
      ...line,
      // An hour and a half at the bench goes on as one line at its total, so
      // the quantity rides in the words where the customer can still read it.
      description:
        fractionalQuantityHundredths === null
          ? line.description
          : `${line.description} (${workOrderQuantityInput(fractionalQuantityHundredths)})`.slice(
              0,
              200,
            ),
    }),
  );
}

/** Send the ready message again, on a staffer's word. */
export const resendReadyNoticeAction = defineAction({
  gate: [BENCH_GATE],
  input: orderSchema,
  invalid: onBoard,
  async run(ctx, { workOrderId }) {
    const landing = ticket(ctx, workOrderId);
    const outcome = await sendWorkOrderReadyNotice(ctx.db, {
      shopId: ctx.shopId,
      workOrderId,
      resendByPersonId: ctx.personId,
    });
    if (!outcome.ok) {
      return land(landing, outcome.reason === "not_ready" ? "ready-not-ready" : "not-found");
    }
    return land(
      landing,
      outcome.status === "sent"
        ? "ready-sent"
        : outcome.status === "no_contact"
          ? "ready-no-contact"
          : outcome.status === "not_configured"
            ? "ready-not-configured"
            : "ready-failed",
    );
  },
});

const BILL_REFUSAL = {
  not_found: "not-found",
  not_customer: "invalid",
  no_lines: "bill-no-lines",
  already_billed: "bill-already",
  not_authorized: "bill-not-authorized",
  not_connected: "bill-not-connected",
  invalid: "bill-invalid",
  tax_location_required: "bill-tax-location",
  stripe_failed: "bill-stripe-failed",
} as const;

/**
 * **Send the bill.** Owner or manager work, with no step-up, exactly
 * like raising an order from Orders (H-20260724-staff-role-reach, ADR 20260803-invoicing-role-gate):
 * this *is* raising an order, built from the ticket's lines rather than typed.
 */
export const sendWorkOrderBillAction = defineAction({
  gate: [BENCH_GATE],
  input: orderSchema,
  invalid: onBoard,
  async run(ctx, { workOrderId }) {
    const landing = ticket(ctx, workOrderId);
    // Asked here rather than as a declared gate: the refusal lands on the ticket.
    if (!(await canPersonManageOrders(ctx.db, ctx.shopId, ctx.personId))) {
      return land(landing, "bill-not-authorized");
    }
    const bill = await billableTicket(ctx, workOrderId);
    if (!bill) return land(landing, "not-found");
    const outcome = await billWorkOrder(ctx.db, {
      shopId: ctx.shopId,
      workOrderId: bill.detail.workOrder.id,
      actorPersonId: ctx.personId,
      description: bill.description,
      lineItems: bill.lineItems,
    });
    if (!outcome.ok) return land(landing, BILL_REFUSAL[outcome.reason]);
    // `createOrder` queued an `order.created` integration event; drain it after
    // this response, as Orders does (ADR 20260919-integration-delivery-is-write-driven).
    dispatchIntegrationsAfterResponse();
    return land(landing, "bill-sent");
  },
});

/** Turn a customer piece's service reminders off, or back on, from the diver record. */
export const setCustomerGearRemindersAction = defineAction({
  gate: [BENCH_GATE],
  input: z.object({
    customerGearItemId: single(z.uuid()),
    personId: single(z.uuid()),
    on: single(z.enum(["true", "false"])),
  }),
  invalid: onBoard,
  async run(ctx, input) {
    const back = ctx.path("divers", input.personId);
    const on = input.on === "true";
    const outcome = await setCustomerGearReminders(ctx.db, {
      shopId: ctx.shopId,
      customerGearItemId: input.customerGearItemId,
      on,
      actorPersonId: ctx.personId,
    });
    if (!outcome.ok) return land(back, "reminders-not-found");
    return on ? land(back, "reminders-on") : land(back, "reminders-off");
  },
});

const COUNTER_REFUSAL = {
  not_found: "not-found",
  not_customer: "invalid",
  no_lines: "bill-no-lines",
  already_billed: "bill-already",
  invalid: "bill-invalid",
} as const;

/**
 * **Paid at pickup**: the customer paid for the
 * bench job in cash or on the shop's card machine. Any active staff member,
 * as any counter money is (ADR 20261009-counter-payments), with no step-up;
 * `recordWorkOrderCounterPayment` records it as the ticket's bill.
 */
export const recordBenchPaymentAction = defineAction({
  gate: [BENCH_GATE],
  input: paymentSchema,
  invalid: onBoard,
  async run(ctx, { workOrderId, collection }) {
    const landing = ticket(ctx, workOrderId);
    const bill = await billableTicket(ctx, workOrderId);
    if (!bill) return land(landing, "not-found");
    const outcome = await recordWorkOrderCounterPayment(ctx.db, {
      shopId: ctx.shopId,
      workOrderId: bill.detail.workOrder.id,
      actorPersonId: ctx.personId,
      collection,
      description: bill.description,
      lineItems: bill.lineItems,
    });
    if (!outcome.ok) return land(landing, COUNTER_REFUSAL[outcome.reason]);
    await recordShopActivity(ctx.db, {
      shopId: ctx.shopId,
      actorPersonId: ctx.personId,
      write: counterPaymentActivity(outcome.orderId, collection),
    });
    dispatchIntegrationsAfterResponse();
    return land(landing, "bill-paid-counter");
  },
});
