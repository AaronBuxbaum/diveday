import { owedCancellationRefundDetailText } from "@/i18n/owed-cancellation-labels";
import { openTripActionText } from "@/i18n/today-labels";
import {
  failedPhotoDeletionDetailText,
  incidentDraftStartedWhen,
  incidentReportUnfiledSubjectText,
  mediaDeletionKindText,
  openDataSettingsActionText,
  openDateRequestsActionText,
  openInboxActionText,
  openIncidentReportActionText,
  openOrderActionText,
  openOrdersActionText,
  openPaymentSettingsActionText,
  openReviewsActionText,
  paidAfterCancelDetailText,
  paymentDisputeDetailText,
  paymentDisputeSubjectText,
  paymentsRestrictedDetailText,
  paymentsRestrictedSubjectText,
  reviewsPendingSubjectText,
  stuckOperationKindText,
  stuckPaymentOperationDetailText,
  unansweredMessagesSubjectText,
} from "@/i18n/today-office-labels";
import { settingsFragmentHref } from "@/lib/platform/settings-fragments";
import { formatMoneyCents, formatShortDate } from "@/lib/time/format";
import { collapseOwedRefunds, type TodayAction } from "./today";
import type { TodayRowsContext } from "./today-rows-context";

function linkInvoiceControls(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { openOrders } = ctx.wave;
  // The inline invoice control only once the booking was invoiced through Stripe; otherwise the row keeps its `href` to the roster, never a dead button.
  if (actions.some((action) => action.payment)) {
    for (const action of actions) {
      if (!action.payment) continue;
      const order = openOrders.get(action.payment.bookingId);
      action.payment = order
        ? {
            bookingId: action.payment.bookingId,
            orderId: order.id,
            hostedInvoiceUrl: order.hostedInvoiceUrl,
          }
        : undefined;
    }
  }
}

function pushPaymentAlertRows(
  actions: TodayAction[],
  ctx: TodayRowsContext,
  alerts: NonNullable<TodayRowsContext["wave"]["opsAlerts"]>,
): void {
  const { shopSlug, timeZone, locale, t } = ctx;
  const [, , , openDisputes, restrictedSince] = alerts;

  // Bookings already fall back to paying at the shop; this is the standing reminder.
  if (restrictedSince) {
    actions.push({
      id: "payments-restricted",
      kind: "payments_restricted",
      urgency: "now",
      subject: paymentsRestrictedSubjectText(t),
      context: null,
      detail: paymentsRestrictedDetailText(t, formatShortDate(restrictedSince, locale, timeZone)),
      actionLabel: openPaymentSettingsActionText(t),
      href: settingsFragmentHref(shopSlug, "money"),
      dueAt: null,
    });
  }

  // A charge-back (ADR 20261009-stripe-reversals-reach-diveday): one row per undecided dispute, until Stripe decides it.
  for (const dispute of openDisputes) {
    actions.push({
      id: `payment-dispute:${dispute.id}`,
      kind: "payment_dispute",
      urgency: "now",
      subject: dispute.personName ?? paymentDisputeSubjectText(t),
      context: dispute.tripTitle,
      detail: paymentDisputeDetailText(t, {
        amount: formatMoneyCents(dispute.amountCents, dispute.currency, locale),
        due: dispute.evidenceDueBy
          ? formatShortDate(dispute.evidenceDueBy, locale, timeZone)
          : null,
      }),
      actionLabel: dispute.orderId
        ? openOrderActionText(t)
        : dispute.tripId
          ? openTripActionText(t)
          : openOrdersActionText(t),
      href: dispute.orderId
        ? `/shop/${shopSlug}/orders/${dispute.orderId}`
        : dispute.tripId
          ? `/shop/${shopSlug}/trips/${dispute.tripId}`
          : `/shop/${shopSlug}/orders`,
      // The deadline is in the sentence; a dated row would sort against departures.
      dueAt: null,
    });
  }
}

function pushUnfinishedRows(
  actions: TodayAction[],
  ctx: TodayRowsContext,
  alerts: NonNullable<TodayRowsContext["wave"]["opsAlerts"]>,
): void {
  const { shopSlug, timeZone, locale, t } = ctx;
  const [stuckOperations, pendingDeletions] = alerts;

  for (const op of stuckOperations) {
    const when = formatShortDate(op.intent.startedAt, locale, timeZone);
    const tripId = op.canMarkHandled ? null : op.tripId;
    actions.push({
      id: `stuck-payment-op:${op.intent.id}`,
      kind: "stuck_payment_operation",
      urgency: "now",
      subject: op.personName ?? op.tripTitle ?? stuckOperationKindText(t, op.intent.kind),
      context: op.personName && op.tripTitle ? op.tripTitle : null,
      // No Stripe id here: it belongs on Orders.
      detail: op.paidAfterCancel
        ? paidAfterCancelDetailText(t, {
            amount: formatMoneyCents(
              op.paidAfterCancel.amountCents,
              op.paidAfterCancel.currency,
              locale,
            ),
            when,
          })
        : stuckPaymentOperationDetailText(t, op.intent.kind, when),
      actionLabel: tripId ? openTripActionText(t) : openOrdersActionText(t),
      href: tripId
        ? `/shop/${shopSlug}/trips/${tripId}`
        : `/shop/${shopSlug}/orders#payment-operations`,
      dueAt: null,
    });
  }

  for (const attempt of pendingDeletions) {
    actions.push({
      id: `media-deletion:${attempt.id}`,
      kind: "failed_photo_deletion",
      urgency: "now",
      subject: mediaDeletionKindText(t, attempt.kind),
      context: null,
      // Only what a staffer cannot see without it: the file outlived the record.
      detail: failedPhotoDeletionDetailText(t),
      actionLabel: openDataSettingsActionText(t),
      href: settingsFragmentHref(shopSlug, "data"),
      dueAt: null,
    });
  }
}

function pushOwedRefundRows(
  actions: TodayAction[],
  ctx: TodayRowsContext,
  alerts: NonNullable<TodayRowsContext["wave"]["opsAlerts"]>,
): void {
  const { shopSlug, timeZone, locale, t } = ctx;
  const [, , owedSeats] = alerts;
  const { shopCancellation: owedRefunds, owedAfterCancel } = owedSeats;

  // Money owed for a cancelled departure that could not go back on the card; these divers were already emailed. One row per departure (`collapseOwedRefunds`); the Trip surface is the door.
  for (const owed of collapseOwedRefunds(
    owedRefunds.map((row) => ({
      bookingId: row.bookingId,
      diverName: row.diverName,
      tripId: row.tripId,
      tripTitle: row.tripTitle,
      when: formatShortDate(row.tripStartsAt, locale, timeZone),
      amountCents: row.amountCents,
      currency: row.currency,
    })),
    shopSlug,
    locale,
    t,
  )) {
    actions.push(owed);
  }

  for (const owed of owedAfterCancel) {
    actions.push({
      id: `owed-cancellation-refund:${owed.bookingId}`,
      kind: "owed_refund",
      urgency: "now",
      subject: owed.diverName,
      context: owed.tripTitle,
      detail: owedCancellationRefundDetailText(t, {
        amount:
          owed.amountCents === null
            ? null
            : formatMoneyCents(owed.amountCents, owed.currency, locale),
        tripTitle: owed.tripTitle,
        when: formatShortDate(owed.tripStartsAt, locale, timeZone),
        by: owed.cancelledBy,
        reason: owed.reason,
      }),
      actionLabel: openOrdersActionText(t),
      href: `/shop/${shopSlug}/orders`,
      dueAt: null,
    });
  }
}

function pushOfficeRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { shopSlug, timeZone, locale, t, now } = ctx;
  const { reviewsAwaiting, unanswered, openDateRequests, unfiledIncidentDrafts } = ctx.wave;
  // Unfiled incident drafts can sit while the insurer's notice window runs. One row naming the oldest; owners and managers only (`listUnfiledIncidentDrafts`).
  const oldestDraft = unfiledIncidentDrafts[0];
  if (oldestDraft) {
    actions.push({
      id: "incident-reports:unfiled",
      kind: "incident_report_unfiled",
      urgency: "now",
      subject: incidentReportUnfiledSubjectText(t, {
        count: unfiledIncidentDrafts.length,
        name: oldestDraft.createdByName,
        ...incidentDraftStartedWhen(oldestDraft.createdAt, now, locale, timeZone),
      }),
      context: null,
      detail: "",
      actionLabel: openIncidentReportActionText(t),
      href: `/shop/${shopSlug}/trips/${oldestDraft.tripId}/incidents/${oldestDraft.id}`,
      dueAt: null,
    });
  }

  // One row for the whole moderation queue; it informs, never nags. At exactly one it lands on that review's `review-<id>` anchor.
  if (reviewsAwaiting.count > 0) {
    const reviewsHref = `/shop/${shopSlug}/reviews`;
    actions.push({
      id: "reviews:pending",
      kind: "reviews_pending",
      urgency: "later",
      subject: reviewsPendingSubjectText(t, reviewsAwaiting.count),
      context: null,
      detail: "",
      actionLabel: openReviewsActionText(t),
      href: reviewsAwaiting.onlyId
        ? `${reviewsHref}#review-${reviewsAwaiting.onlyId}`
        : reviewsHref,
      dueAt: null,
    });
  }

  // One row for the inbox and open date requests together (ADR 20260907-two-way-inbox); nothing at zero. Opens the inbox when a message waits, else Requests.
  if (unanswered + openDateRequests > 0) {
    actions.push({
      id: "inbox:unanswered",
      kind: "unanswered_messages",
      urgency: "later",
      subject: unansweredMessagesSubjectText(t, {
        messages: unanswered,
        dateRequests: openDateRequests,
      }),
      context: null,
      detail: "",
      actionLabel: unanswered > 0 ? openInboxActionText(t) : openDateRequestsActionText(t),
      href: unanswered > 0 ? `/shop/${shopSlug}/inbox` : `/shop/${shopSlug}/requests`,
      dueAt: null,
    });
  }
}

export function pushShopRows(actions: TodayAction[], ctx: TodayRowsContext): ReadonlySet<string> {
  const { opsAlerts } = ctx.wave;
  linkInvoiceControls(actions, ctx);

  // Platform chores: forced `urgency: "now"` with no departure to derive it; `dueAt: null` sorts them after dated rows.
  const opsStart = actions.length;
  if (opsAlerts) {
    pushPaymentAlertRows(actions, ctx, opsAlerts);
    pushUnfinishedRows(actions, ctx, opsAlerts);
    pushOwedRefundRows(actions, ctx, opsAlerts);
  }

  const opsActionIds = new Set(actions.slice(opsStart).map((action) => action.id));
  pushOfficeRows(actions, ctx);
  return opsActionIds;
}
