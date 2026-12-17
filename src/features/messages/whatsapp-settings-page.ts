import type { AppDb } from "@/db/client";
import { getShopWhatsAppAccount } from "@/db/messages/whatsapp-accounts";

/** The WhatsApp settings page's question: the shop's completed connection, if any. */
export async function getWhatsAppSettingsPage(db: AppDb, shopId: string) {
  return { account: await getShopWhatsAppAccount(db, shopId) };
}
