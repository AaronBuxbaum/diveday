import Link from "next/link";
import { StaffNoticeBanner } from "@/components/StaffNoticeBanner";
import type { LostPaymentDispute, OpenPaymentDispute } from "@/features/money/payment-disputes";
import type { DiverLocale } from "@/i18n/settings";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatMoneyCents, formatShortDate } from "@/lib/time/format";

/**
 * The order header's quiet line: when it was raised, and by whom, then its
 * parents beyond the Orders index the eyebrow already spends.
 *
 * When and by whom were missing entirely once: the orders index shows a date
 * column, and losing it on the way into the one order you opened is exactly
 * the detail a refund argument turns on. `created_by_person_id` was already
 * stored, so nothing new is kept.
 *
 * The diver's record rides here rather than in the header's `actions`, as a
 * `link`-weight control: an order has two parents (the Orders index staff
 * arrive from, and the person whose money it is) and the eyebrow can only
 * spend one. Two secondary buttons in the header said the second one at the
 * same weight as the first and left the page's real act, Refund, competing
 * with navigation. A counter rental's invoice has a third parent, the ticket
 * it billed for, linked the same way (ADR 20260815-minimal-gear-register,
 * amended 2026-10-08). The page reads that ticket (`loadOrderHeader`) and hands it in.
 */
export function OrderMeta({
  order,
  personId,
  createdBy,
  rentalTicketId,
  shopSlug,
  locale,
  timezone,
  t,
}: {
  order: { createdAt: Date };
  personId: string | null;
  /**
   * Who raised it, or `online` when the diver bought it on the shop's public
   * pages and nobody on the staff did.
   */
  createdBy: { name: string | null; online: boolean };
  /** The counter-rental ticket this invoice billed for, when it billed for one. */
  rentalTicketId: string | null;
  shopSlug: string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
}) {
  const linkClass = "font-medium text-primary hover:underline";
  return (
    <p className="text-sm text-muted">
      {t("orders.detail.raisedOn", { date: formatShortDate(order.createdAt, locale, timezone) })}
      {createdBy.online
        ? ` · ${t("orders.detail.boughtOnline")}`
        : createdBy.name
          ? ` · ${t("orders.detail.createdBy", { name: createdBy.name })}`
          : ""}
      {personId ? (
        <>
          {" · "}
          <Link href={shopPath(shopSlug, "divers", personId)} className={linkClass}>
            {t("orders.detail.diverRecord")}
          </Link>
        </>
      ) : null}
      {rentalTicketId ? (
        <>
          {" · "}
          <Link href={shopPath(shopSlug, "gear", "rentals", rentalTicketId)} className={linkClass}>
            {t("gear.prep.ticketDoor")}
          </Link>
        </>
      ) : null}
    </p>
  );
}

/** The order's open dispute, then each lost one, as the detail page heads them. */
export function OrderDisputes({
  header,
  ...shared
}: {
  header: { dispute: OpenPaymentDispute | null; lostDisputes: LostPaymentDispute[] };
  timezone: string;
  locale: DiverLocale;
  t: StaffTranslator;
}) {
  return (
    <>
      <OrderDisputeBanner dispute={header.dispute} {...shared} />
      <OrderLostDisputes lost={header.lostDisputes} {...shared} />
    </>
  );
}

/**
 * A card dispute the diver's bank opened against this order and has not
 * decided (ADR 20261009-stripe-reversals-reach-diveday): the amount, and the
 * date Stripe needs the shop's evidence by. Today carries the same row; here
 * it sits on the money it is about. Renders nothing when there is none; the
 * page's `loadOrderHeader` withholds it from a reader who may not see the
 * shop's money.
 */
export function OrderDisputeBanner({
  dispute,
  timezone,
  locale,
  t,
}: {
  dispute: OpenPaymentDispute | null;
  timezone: string;
  locale: DiverLocale;
  t: StaffTranslator;
}) {
  if (!dispute) return null;
  const amount = formatMoneyCents(dispute.amountCents, dispute.currency, locale);
  return (
    <StaffNoticeBanner tone="warning">
      {dispute.evidenceDueBy
        ? t("orders.detail.disputeOpen", {
            amount,
            due: formatShortDate(dispute.evidenceDueBy, locale, timezone),
          })
        : t("orders.detail.disputeOpenNoDeadline", { amount })}
    </StaffNoticeBanner>
  );
}

/**
 * The reversal line of each card dispute the shop lost on this order (issue
 * #2292): what the bank took back, and when. The order above still says what
 * was paid; this is the money that left after. Renders nothing when none was
 * lost; `loadOrderHeader` withholds it as it does the open dispute.
 */
export function OrderLostDisputes({
  lost,
  timezone,
  locale,
  t,
}: {
  lost: LostPaymentDispute[];
  timezone: string;
  locale: DiverLocale;
  t: StaffTranslator;
}) {
  if (lost.length === 0) return null;
  return (
    <>
      {lost.map((dispute) => (
        <StaffNoticeBanner key={dispute.id} tone="danger">
          {t("orders.detail.disputeLost", {
            amount: formatMoneyCents(dispute.amountCents, dispute.currency, locale),
            date: formatShortDate(dispute.reversedAt, locale, timezone),
          })}
        </StaffNoticeBanner>
      ))}
    </>
  );
}
