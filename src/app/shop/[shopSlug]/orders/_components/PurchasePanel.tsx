import { randomUUID } from "node:crypto";
import { AddPanel } from "@/components/AddPanel";
import type { ShopSurface } from "@/features/accounts/session";
import { getPurchaseForm } from "@/features/money/recorded-purchases";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { currencyFractionDigits } from "@/lib/money/money";
import type { OrdersSearch } from "../_lib/orders-search";
import { purchasePanelHref } from "../_lib/purchase-panel-links";
import { PurchaseForm } from "./PurchaseForm";

const PURCHASE_WORDS = [
  "orders.purchase",
  "orders.new",
  "orders.localDue",
  "orders.collection",
  "words.busy.recording",
] as const;

export function PurchasePanel({
  open,
  surface,
  search,
  t,
  locale,
  personId,
}: {
  open: boolean;
  surface: Pick<ShopSurface, "db" | "shop" | "session">;
  search: OrdersSearch;
  t: StaffTranslator;
  locale: string;
  personId?: string;
}) {
  return (
    <AddPanel
      open={open}
      id="purchase"
      title={t("orders.purchase.title")}
      description={t("orders.purchase.explanation")}
      closeHref={purchasePanelHref(surface.shop.slug, search, false)}
      closeLabel={t("shared.addPanel.close")}
    >
      <PurchasePanelBody {...{ surface, locale, personId }} />
    </AddPanel>
  );
}
async function PurchasePanelBody({
  surface: { db, shop, session },
  locale,
  personId,
}: {
  surface: Pick<ShopSurface, "db" | "shop" | "session">;
  locale: string;
  personId?: string;
}) {
  const data = await getPurchaseForm(db, {
    shopId: shop.id,
    personId: session.user.personId,
    customerId: personId,
  });
  if (!data) return null;
  const currency = data.currency;
  return (
    <StaffIntlProvider locale={locale} timeZone={shop.timezone} namespaces={PURCHASE_WORDS}>
      <PurchaseForm
        attemptId={randomUUID()}
        {...{ currency, locale }}
        step={currencyFractionDigits(currency) === 0 ? "1" : "0.01"}
        customer={data.customer}
        canCreateDue={data.canCreateDue}
      />
    </StaffIntlProvider>
  );
}
