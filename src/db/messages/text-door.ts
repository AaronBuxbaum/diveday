import { eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { shops } from "@/db/schema";
import {
  DEMO_SHOP_HELD_DELIVERY,
  type ShopTexts,
  type SmsProvider,
  shopTexts,
  smsProviderFromEnvironment,
  type WithheldDelivery,
} from "@/lib/messages/notifications";
import { isSmsOptedOut } from "./sms-opt-outs";

/** Null when this shop may text; a demo shop texts nobody, on any channel. */
export async function textsWithheld(
  db: DbExecutor,
  shopId: string,
): Promise<WithheldDelivery | null> {
  const [shop] = await db
    .select({ isDemo: shops.isDemo })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  return shop?.isDemo ? DEMO_SHOP_HELD_DELIVERY : null;
}

/**
 * The one door a text leaves through: it holds a demo shop, and refuses a number on the STOP list as a
 * failure, so a phone-only diver's row says why no text arrived.
 */
export function textsFor(
  db: DbExecutor,
  shopId: string,
  inner: SmsProvider = smsProviderFromEnvironment(),
): ShopTexts {
  let asked: ReturnType<typeof textsWithheld> | undefined;
  const withheld = () => {
    asked ??= textsWithheld(db, shopId);
    return asked;
  };
  const isStopListed = (phone: string) => isSmsOptedOut(db, phone);
  return {
    [shopTexts]: true,
    configured: inner.configured,
    isStopListed,
    mayNotReach: async (phone) => (await withheld()) !== null || (await isStopListed(phone)),
    async send(message, options) {
      if (await isStopListed(message.to)) {
        return { status: "failed", retryable: false, errorCode: "opted_out" };
      }
      const hold = inner.configured === false ? null : await withheld();
      return hold ?? inner.send(message, options);
    },
  };
}

export type TextDoors = (db: DbExecutor, shopId: string) => ShopTexts;

/** Doors for a pass over many shops, on one provider: its client paces itself once the carrier throttles. */
export function textDoors(inner: SmsProvider = smsProviderFromEnvironment()): TextDoors {
  return (db, shopId) => textsFor(db, shopId, inner);
}
