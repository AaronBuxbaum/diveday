import { canPersonManagePaymentSettings } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { getShopStripeAccount, stripeCurrencyMismatch } from "@/db/money/stripe-accounts";
import { shopHasPricedRecords } from "@/db/shop-setup/shops";
import { countBoatsWithoutRadioIdentity } from "@/features/crew-and-boats/boats";
import { readShopConnections } from "@/features/shop-setup/connections";

export { canPersonManageShopSettings } from "@/db/accounts/authz";

export async function getSettingsHubPage(
  db: AppDb,
  {
    shopId,
    personId,
    shopCurrency,
    hasBoatDiving,
    canManageMessaging,
  }: {
    shopId: string;
    personId: string;
    shopCurrency: string;
    hasBoatDiving: boolean;
    canManageMessaging: boolean;
  },
) {
  const account = await getShopStripeAccount(db, shopId);
  const canPayments = await canPersonManagePaymentSettings(db, shopId, personId);
  // Only asked when the select that needs it will render — the warning below is
  // about what changing the currency would do, and most staff never see it.
  const hasPricedRecords = canPayments ? await shopHasPricedRecords(db, shopId) : false;
  // The fleet's door names the boats the emergency card still reads off the
  // shop's vessel line (review B1); a shop with no boat diving has no door.
  const boatsWithoutRadioIdentity = hasBoatDiving
    ? await countBoatsWithoutRadioIdentity(db, shopId)
    : 0;
  // The sender's state word, for the pill on its door; read only for the roles
  // who see the door.
  const whatsappState = canManageMessaging
    ? (await readShopConnections(db, shopId)).find((c) => c.provider === "whatsapp")?.state
    : undefined;
  return {
    account,
    currencyMismatch: stripeCurrencyMismatch(shopCurrency, account),
    canPayments,
    hasPricedRecords,
    boatsWithoutRadioIdentity,
    whatsappState,
  };
}
