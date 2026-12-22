import { randomUUID } from "node:crypto";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import type { Order } from "@/db/schema";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { currencyFractionDigits } from "@/lib/money/money";
import { voidLocalOrderAction } from "../../local-order-actions";
import { LocalReceiptForm } from "./LocalReceiptForm";

export function LocalOrderControls({
  order,
  canManage,
  t,
}: {
  order: Order;
  canManage: boolean;
  t: StaffTranslator;
}) {
  if (order.collection !== "local_invoice" || order.status !== "open") return null;
  return (
    <section className="mt-6 border-t border-border pt-5">
      <h2 className="text-base font-semibold">{t("orders.localDue.open")}</h2>
      <p className="mt-2 text-sm text-muted">{t("orders.localDue.help")}</p>
      <LocalReceiptForm
        orderId={order.id}
        attemptId={randomUUID()}
        totalCents={order.totalCents}
        currency={order.currency}
        step={currencyFractionDigits(order.currency) === 0 ? "1" : "0.01"}
      />
      {canManage ? (
        <form action={voidLocalOrderAction} className="mt-4">
          <input type="hidden" name="orderId" value={order.id} />
          <SubmitButton
            pendingLabel={t("orders.detail.voiding")}
            className={buttonClass({ variant: "ghost" })}
          >
            {t("orders.localDue.void")}
          </SubmitButton>
        </form>
      ) : null}
    </section>
  );
}
