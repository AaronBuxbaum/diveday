import type { AppDb } from "@/db/client";
import { isRehearsalTrip } from "@/db/demo/rehearsals";
import { stopListedSmsProvider } from "@/db/messages/sms-opt-outs";
import { whatsAppProvidersForShops } from "@/db/messages/whatsapp-accounts";
import {
  type CourtesyProvider,
  type CourtesyResult,
  type DepartureCall,
  type DepartureCallMoney,
  departureCallText,
  type SmsProvider,
  sendCourtesyMessage,
  smsProviderFromEnvironment,
  smsRecipient,
} from "@/lib/messages/notifications";

/** The text transports for one shop's departure calls; injectable for tests. */
export type DepartureCallChannels = {
  smsProvider?: SmsProvider;
  whatsAppProviders?: Map<string, CourtesyProvider>;
};

export type DepartureCallTexter = (seat: {
  phone: string | null | undefined;
  locale: string;
  tripTitle: string;
  startsAt: Date;
  url: string;
  money?: DepartureCallMoney;
}) => Promise<CourtesyResult | null>;

/**
 * **A cancellation or a hold reaches the diver's phone** (notifications-01).
 * The shop's WhatsApp when it has connected one, else SMS; a STOP holds on both
 * (`sendCourtesyMessage`). Null when the seat has no textable phone. One text
 * per call per seat; the caller decides whether the email also went. A
 * rehearsal's texter texts nobody.
 */
export async function departureCallTexter(
  db: AppDb,
  shop: { id: string; name: string; timezone: string },
  tripId: string,
  call: DepartureCall,
  channels: DepartureCallChannels = {},
): Promise<DepartureCallTexter> {
  // A rehearsal sends nothing to anyone (ADR 20261012-rehearsal-departures).
  if (await isRehearsalTrip(db, shop.id, tripId)) return async () => null;
  const sms = stopListedSmsProvider(db, channels.smsProvider ?? smsProviderFromEnvironment());
  const whatsapp =
    (channels.whatsAppProviders ?? (await whatsAppProvidersForShops(db, [shop.id]))).get(shop.id) ??
    null;
  return async (seat) => {
    const to = smsRecipient(seat.phone);
    if (!to) return null;
    const body = departureCallText(call, {
      locale: seat.locale,
      shopName: shop.name,
      tripTitle: seat.tripTitle,
      startsAt: seat.startsAt,
      timezone: shop.timezone,
      url: seat.url,
      money: seat.money,
    });
    return sendCourtesyMessage(
      { to, body, locale: seat.locale, shopName: shop.name },
      { sms, whatsapp },
    );
  };
}
