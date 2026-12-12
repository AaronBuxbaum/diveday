import type { MediaDeletionKind, PaymentOperationKind } from "@/db/schema";
import type { DepthUnit } from "@/lib/sites/depth-units";
import type { TemperatureUnit } from "@/lib/sites/temperature-units";
import { calendarDateInTimezone, calendarDaysBetween } from "@/lib/time/calendar-date";
import { formatRelativeDay, formatShortDate, formatWeekday } from "@/lib/time/format";
import type { StaffMessageKey, StaffTranslator } from "./staff-messages";

/**
 * A stuck operation's kind word ("Invoice", "Refund", "Checkout"), matching
 * Orders' own wording. Keyed by the `payment_operation_kind` enum rather than
 * by `string`, so a fourth kind is a compile error here instead of a Stripe
 * enum value standing in for a word on the queue.
 */
const STUCK_OPERATION_KIND_KEYS: Record<PaymentOperationKind, StaffMessageKey> = {
  checkout_session: "today.opsAlert.operationKind.checkoutSession",
  invoice: "today.opsAlert.operationKind.invoice",
  refund: "today.opsAlert.operationKind.refund",
};

/**
 * A stuck photo-deletion's media kind, matching Settings' own wording.
 *
 * Keyed by the `media_deletion_kind` enum, which is what closes the gap this
 * map shipped with: it held seven of the enum's nine kinds, and
 * the media-deletion read (`src/db/platform/unfinished.ts`) filters by shop and staleness and by nothing
 * else, so a stuck shop-logo or cover-photo deletion — both queued from
 * Settings' own image forms — put the raw `shop_logo` through as the Today
 * row's subject and again inside its sentence. `certification_card` is
 * unreachable and keeps its word anyway, for the reason `src/db/schema.ts`
 * gives at the enum: Postgres cannot drop an enum member, so a pre-release row
 * still renders.
 */
const MEDIA_DELETION_KIND_KEYS: Record<MediaDeletionKind, StaffMessageKey> = {
  course_photo: "today.opsAlert.mediaKind.coursePhoto",
  recap_photo: "today.opsAlert.mediaKind.recapPhoto",
  arrival_photo: "today.opsAlert.mediaKind.arrivalPhoto",
  // Queued by diver erasure (ADR 20260802-diver-data-erasure).
  certification_card: "today.opsAlert.mediaKind.certificationCard",
  waiver_document: "today.opsAlert.mediaKind.waiverDocument",
  dive_site_photo: "today.opsAlert.mediaKind.diveSitePhoto",
  shop_logo: "today.opsAlert.mediaKind.shopLogo",
  shop_hero: "today.opsAlert.mediaKind.shopHero",
  staff_profile: "today.opsAlert.mediaKind.staffProfile",
  boat_photo: "today.opsAlert.mediaKind.boatPhoto",
  payment_receipt: "today.opsAlert.mediaKind.paymentReceipt",
};

/** A stuck operation's kind word, standalone — `src/features/day/today/today-reader.ts` uses this for the row's `subject`. */
export function stuckOperationKindText(
  t: StaffTranslator,
  operationKind: PaymentOperationKind,
): string {
  return t(STUCK_OPERATION_KIND_KEYS[operationKind]);
}

/** A failed deletion's media kind word, standalone — `src/features/day/today/today-reader.ts` uses this for the row's `subject`. */
export function mediaDeletionKindText(t: StaffTranslator, mediaKind: MediaDeletionKind): string {
  return t(MEDIA_DELETION_KIND_KEYS[mediaKind]);
}

/**
 * A stuck Stripe operation's detail line — the chore the Orders
 * index's payment-ops panel owns, surfaced here as an `urgency: "now"` row.
 *
 * **No Stripe object id.** It used to end in "(Stripe: cs_e2e_stuck)", which
 * is the machinery wearing a staff sentence (principle 4, "never surface the
 * implementation"): nobody types a session id into anything from this page.
 * The id still rides the Orders queue, where the object it names is, and where
 * a reconciliation actually happens.
 */
export function stuckPaymentOperationDetailText(
  t: StaffTranslator,
  operationKind: PaymentOperationKind,
  when: string,
): string {
  return t("today.opsAlert.stuckDetail", {
    kind: stuckOperationKindText(t, operationKind),
    when,
  });
}

/**
 * A failed/stuck photo-deletion's detail line, mirroring Settings'
 * media-deletions queue. The media kind is the row's own `subject` and the
 * queued-at date is bookkeeping, so neither is repeated here: what a staffer
 * cannot see without the sentence is that the file outlived the record.
 */
export function failedPhotoDeletionDetailText(t: StaffTranslator): string {
  return t("today.opsAlert.mediaDeletionDetail");
}

/**
 * A refund the shop owes for a departure it cancelled — the diver's name is the
 * row's subject, so this line carries the amount and the departure it was for.
 */
export function owedRefundDetailText(
  t: StaffTranslator,
  input: { amount: string | null; tripTitle: string; when: string },
): string {
  return input.amount === null
    ? t("today.opsAlert.owedRefundDetailNoAmount", {
        tripTitle: input.tripTitle,
        when: input.when,
      })
    : t("today.opsAlert.owedRefundDetail", {
        amount: input.amount,
        tripTitle: input.tripTitle,
        when: input.when,
      });
}

/**
 * The same money, for a departure that owes several divers at once (principle
 * 9). Five consecutive rows each repeating "You cancelled the departure and
 * the money couldn’t go back by card" is one fact said five times; the group
 * says it once and names who is waiting.
 */
export function owedRefundGroupSubjectText(t: StaffTranslator, count: number): string {
  return t("today.opsAlert.owedRefundGroupSubject", { count });
}

export function owedRefundGroupDetailText(
  t: StaffTranslator,
  input: { amount: string | null; tripTitle: string; when: string; names: string },
): string {
  return input.amount === null
    ? t("today.opsAlert.owedRefundGroupDetailNoAmount", {
        tripTitle: input.tripTitle,
        when: input.when,
        names: input.names,
      })
    : t("today.opsAlert.owedRefundGroupDetail", {
        amount: input.amount,
        tripTitle: input.tripTitle,
        when: input.when,
        names: input.names,
      });
}

/**
 * A stuck payment operation's action label when there's no trip to point at
 * instead — the Orders index, which carries the reconciliation panel these rows
 * mirror. (It used to say "Reports"; the queue moved when the monthly report
 * became only a report.)
 */
/**
 * The pending-reviews queue row: how many divers are waiting to be heard.
 *
 * The count *is* the row. The line under it ("Divers wrote about their trips.
 * Publish the good words or hide the rest.") taught the feature to somebody
 * who had already found it, every morning, forever — copy-restraint's fifth
 * deletion.
 */
/**
 * The unfiled incident report line: how many
 * drafts sit unfiled, and who started the oldest and when. `day` says how
 * `when` reads: `relative` ("today", "yesterday"), `weekday` ("Tuesday"),
 * `date` ("Oct 12"), so each language can put its own word before a date.
 */
export function incidentReportUnfiledSubjectText(
  t: StaffTranslator,
  input: { count: number; name: string; when: string; day: "relative" | "weekday" | "date" },
): string {
  return t("today.incidentReportUnfiled.subject", input);
}

/**
 * When a draft was started, the way the desk says it: "today" or "yesterday",
 * the weekday within the past week ("Tuesday"), else the date ("Oct 12"). In
 * the shop's zone, by calendar day.
 */
export function incidentDraftStartedWhen(
  startedAt: Date,
  now: Date,
  locale: string,
  timeZone: string,
): { day: "relative" | "weekday" | "date"; when: string } {
  const daysAgo = calendarDaysBetween(
    calendarDateInTimezone(startedAt, timeZone),
    calendarDateInTimezone(now, timeZone),
  );
  if (daysAgo >= 0 && daysAgo <= 1) {
    return { day: "relative", when: formatRelativeDay(startedAt, now, locale, timeZone) };
  }
  if (daysAgo > 1 && daysAgo < 7) {
    return { day: "weekday", when: formatWeekday(startedAt, locale, timeZone) };
  }
  return { day: "date", when: formatShortDate(startedAt, locale, timeZone) };
}

export function openIncidentReportActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openIncidentReport");
}

export function reviewsPendingSubjectText(t: StaffTranslator, count: number): string {
  return t("today.reviewsPending.subject", { count });
}

export function openReviewsActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openReviews");
}

/**
 * The unanswered-inbox row (ADR 20260907-two-way-inbox): how many divers wrote
 * and are still waiting. One row for the whole inbox, never one per message —
 * the same shape the reviews queue above takes, and for the same reason. And,
 * for the same reason as the reviews row, the count is the whole row: the
 * second sentence named the surface the tap already opens.
 */
/** What is waiting on an answer: messages, open date requests, or both. */
export function unansweredMessagesSubjectText(
  t: StaffTranslator,
  { messages, dateRequests }: { messages: number; dateRequests: number },
): string {
  if (dateRequests === 0) return t("today.unansweredMessages.subject", { count: messages });
  if (messages === 0) {
    return t("today.unansweredMessages.subjectDateRequests", { count: dateRequests });
  }
  return t("today.unansweredMessages.subjectBoth", { messages, requests: dateRequests });
}

export function openDateRequestsActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openRequests");
}

export function openInboxActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openInbox");
}

/**
 * The units row: the one first-run question a trading shop can still have open.
 *
 * Worded as a question about *money, depth and temperature* (the three units the first-run
 * checklist names too), not about a settings page —
 * "confirm your units" says nothing a reader could act on, while the currency a
 * card is charged in is the fact that makes this worth a row at all.
 */
export function unitsUnconfirmedSubjectText(
  t: StaffTranslator,
  input: { currency: string; depthUnit: DepthUnit; temperatureUnit: TemperatureUnit },
): string {
  return t("today.unitsUnconfirmed.subject", {
    currency: input.currency,
    depth: t(
      input.depthUnit === "feet" ? "today.unitsUnconfirmed.feet" : "today.unitsUnconfirmed.meters",
    ),
    temperature: t(
      input.temperatureUnit === "fahrenheit"
        ? "today.unitsUnconfirmed.fahrenheit"
        : "today.unitsUnconfirmed.celsius",
    ),
  });
}

export function unitsUnconfirmedDetailText(t: StaffTranslator): string {
  return t("today.unitsUnconfirmed.detail");
}

export function openUnitsActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openUnits");
}

export function openOrdersActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openOrders");
}

export function openOrderActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openOrder");
}

/**
 * A card dispute's row (ADR 20261009-stripe-reversals-reach-diveday). The
 * subject is the diver; this line is what the owner has to act on — how much,
 * and the day Stripe stops taking evidence. A dispute with no deadline (an
 * inquiry Stripe is still handling) says only where to answer it.
 */
export function paymentDisputeDetailText(
  t: StaffTranslator,
  input: { amount: string; due: string | null },
): string {
  return input.due === null
    ? t("today.opsAlert.disputeDetailNoDeadline", { amount: input.amount })
    : t("today.opsAlert.disputeDetail", { amount: input.amount, due: input.due });
}

/** A dispute's subject when no diver can be named for it. */
export function paymentDisputeSubjectText(t: StaffTranslator): string {
  return t("today.opsAlert.disputeSubject");
}

/** Stripe turned card payments off: the row's subject. */
export function paymentsRestrictedSubjectText(t: StaffTranslator): string {
  return t("today.opsAlert.restrictedSubject");
}

/** Since when, and what divers do meanwhile; Stripe's reason stays in Stripe. */
export function paymentsRestrictedDetailText(t: StaffTranslator, when: string): string {
  return t("today.opsAlert.restrictedDetail", { when });
}

export function openPaymentSettingsActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openPaymentSettings");
}

/**
 * A stuck photo-deletion's action label — Settings' "Data"
 * group, where the retry button for it now lives.
 */
export function openDataSettingsActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openDataSettings");
}

export function openPrepListActionText(t: StaffTranslator): string {
  return t("today.actionLabel.openPrepList");
}
