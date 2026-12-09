import type { AppDb } from "@/db/client";
import { getShopWhatsAppAccount } from "@/db/messages/whatsapp-accounts";

export { canPersonManageMessagingSettings } from "@/db/accounts/authz";

/** The WhatsApp settings page's question: the shop's completed connection, if any. */
export async function getWhatsAppSettingsPage(db: AppDb, shopId: string) {
  return { account: await getShopWhatsAppAccount(db, shopId) };
}
