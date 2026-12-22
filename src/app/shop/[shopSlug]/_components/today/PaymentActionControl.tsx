"use client";

import { useActionState } from "react";
import { IDLE_INVOICE_RESEND_STATE } from "@/app/actions/invoice-resend-types";
import { resendInvoiceAction } from "@/app/actions/invoices";
import { ActionResultNotice } from "@/app/shop/[shopSlug]/_components/today/ActionResultNotice";
import { Copyable } from "@/components/Copyable";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

function CopyLinkButton({ hostedInvoiceUrl }: { hostedInvoiceUrl: string }) {
  const t = useStaffTranslations();
  return (
    <Copyable
      layout="inline"
      className="shrink-0"
      value={hostedInvoiceUrl}
      copyLabel={t("today.paymentAction.copyLink")}
      copiedLabel={t("today.paymentAction.linkCopied")}
      failedLabel={t("today.paymentAction.copyFailed")}
    />
  );
}

/**
 * The Today queue's in-place fix for a `payment_due` row that was actually
 * invoiced through Stripe: copy the diver's hosted payment link, or resend
 * the invoice email, without leaving the queue for the roster. Only rendered
 * when `src/features/day/today/today-reader.ts` found a still-open order for the booking — a
 * booking never invoiced (paid at the counter, or invoicing wasn't wired up)
 * has nothing here to act on, and the caller keeps its plain roster link
 * instead of rendering this with no order to work from.
 */
export function PaymentActionControl({
  orderId,
  hostedInvoiceUrl,
}: {
  orderId: string;
  hostedInvoiceUrl: string | null;
}) {
  const t = useStaffTranslations();
  const [state, formAction] = useActionState(resendInvoiceAction, IDLE_INVOICE_RESEND_STATE);
  const errorCopy = {
    not_found: t("today.paymentAction.errors.notFound"),
    not_open: t("today.paymentAction.errors.notOpen"),
    not_configured: t("today.paymentAction.errors.notConfigured"),
    failed: t("today.paymentAction.errors.failed"),
    rate_limited: t("shared.limits.sendLimit", { thing: "invoices" }),
  } as const;

  return (
    <div className="flex flex-col items-end gap-1 sm:text-end">
      <div className="flex flex-wrap justify-end gap-2">
        {hostedInvoiceUrl ? <CopyLinkButton hostedInvoiceUrl={hostedInvoiceUrl} /> : null}
        <form action={formAction} className="flex sm:inline-flex">
          <input type="hidden" name="orderId" value={orderId} />
          <SubmitButton
            pendingLabel={t("today.paymentAction.resending")}
            className={buttonClass({ variant: "secondary", size: "sm", className: "shrink-0" })}
          >
            {t("today.paymentAction.resendInvoice")}
          </SubmitButton>
        </form>
      </div>
      <ActionResultNotice
        status={state.status}
        sentMessage={t("today.paymentAction.invoiceResent")}
        errorMessage={state.status === "error" ? errorCopy[state.reason] : undefined}
      />
    </div>
  );
}
