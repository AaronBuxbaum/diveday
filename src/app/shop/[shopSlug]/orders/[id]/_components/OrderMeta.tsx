import Link from "next/link";
import { StaffNoticeBanner } from "@/components/StaffNoticeBanner";
import type { LostPaymentDispute, OpenPaymentDispute } from "@/features/money/payment-disputes";
import type { DiverLocale } from "@/i18n/settings";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatMoneyCents, formatShortDate } from "@/lib/time/format";

/**
 * The order header's quiet line: when it was raised, and by whom, then its parents beyond the
 * Orders index the eyebrow already spends. A counter rental's invoice has a third parent, the
 * ticket it billed for, linked the same way (ADR 20260815-minimal-gear-register).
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
 * A card dispute the diver's bank opened against this order and has not decided (ADR
 * 20261009-stripe-reversals-reach-diveday): the amount, and the date Stripe needs the shop's
 * evidence by.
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
 * The reversal line of each card dispute the shop lost on this order: what the bank took back, and
 * when.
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
