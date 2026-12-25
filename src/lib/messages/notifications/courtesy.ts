import { diverTranslator } from "@/i18n/messages";
import { log } from "@/lib/platform/log";
import { NOTIFICATION_PROVIDER_TIMEOUT_MS, type WithheldDelivery } from "./provider";

const COURTESY_CHANNEL_TIMEOUT_MS = NOTIFICATION_PROVIDER_TIMEOUT_MS / 2;

function channelSignal(overallSignal?: AbortSignal): AbortSignal {
  const channelTimeout = AbortSignal.timeout(COURTESY_CHANNEL_TIMEOUT_MS);
  return overallSignal ? AbortSignal.any([overallSignal, channelTimeout]) : channelTimeout;
}

/**
 * The courtesy text channel beside a reminder or recap email, and the tracked channel for a phone-only
 * diver. Prefers the shop's own WhatsApp (ADR 20260802-whatsapp-cloud-api-per-shop) over DiveDay's
 * SMS (ADR 20260802-sns-sms-adapter); the one rule choosing between them lives here.
 */

export type CourtesyChannel = "sms" | "whatsapp";

/** `NotificationDelivery` minus `retryAfterMs`, so a courtesy result records through the same seam. */
export type CourtesyDelivery =
  | { status: "sent"; providerMessageId: string }
  | { status: "not_configured" }
  | WithheldDelivery
  | {
      status: "failed";
      retryable?: boolean;
      httpStatus?: number;
      errorCode?: string;
      detail?: string;
    };

export type CourtesyMessage = {
  /** Recipient in E.164 form, e.g. +13055551234. Each adapter normalizes further. */
  to: string;
  /** Plain-text body; keep it short — one SMS segment where possible. */
  body: string;
  /**
   * The WhatsApp body when it differs: only WhatsApp has a reply path (ADR 20260909-reply-keywords), and
   * the channel is chosen here, after the call site, possibly falling back to SMS.
   */
  whatsAppBody?: string;
  /** The shop the message is from; WhatsApp templates name it, SMS bodies already embed it. */
  shopName: string;
  /** The diver's language: WhatsApp wraps the body in the template in it, where the shop has one. */
  locale?: string | null;
};

/** What `sendCourtesyMessage` takes: the message plus the SMS-only line. */
export type CourtesySend = CourtesyMessage & {
  /** The diver's language for the SMS's own "Reply STOP to opt out." (ADR 20261007-sms-stop-and-help); never on WhatsApp. */
  locale: string | null | undefined;
};

export interface CourtesyProvider {
  send(message: CourtesyMessage, options?: { signal?: AbortSignal }): Promise<CourtesyDelivery>;
}

export const shopTexts: unique symbol = Symbol("shopTexts");

/** One shop's way to text a number, made only by `textsFor` (`src/db/messages/text-door.ts`). */
export interface ShopTexts {
  readonly [shopTexts]: true;
  send(
    message: { to: string; body: string },
    options?: { signal?: AbortSignal },
  ): Promise<CourtesyDelivery>;
  isStopListed(phone: string): Promise<boolean>;
  /** Nothing from this shop goes to this number, on any channel. */
  mayNotReach(phone: string): Promise<boolean>;
  /** False when no SMS credentials are set, so every send is `not_configured`. */
  readonly configured?: boolean;
}

export type CourtesyResult = {
  /** Which channel produced `delivery` — what a staff surface should name. */
  channel: CourtesyChannel;
  delivery: CourtesyDelivery;
};

export type CourtesyProviders = {
  /** The shop's own WhatsApp sender, or null when it hasn't connected one. */
  whatsapp?: CourtesyProvider | null;
  sms: ShopTexts;
};

/**
 * Send one courtesy message: the shop's WhatsApp when connected, else SMS; never both. Any non-`sent`
 * WhatsApp outcome falls back to SMS now rather than retrying later (usually not on WhatsApp, 131026).
 * A STOP-listed number and a demo shop's diver get neither. With WhatsApp and no SMS credentials, the WhatsApp failure is returned.
 */
export async function sendCourtesyMessage(
  message: CourtesySend,
  providers: CourtesyProviders,
  options?: { signal?: AbortSignal },
): Promise<CourtesyResult> {
  const { locale, ...courtesy } = message;
  const smsStopLine = diverTranslator(locale)("notifications.sms.stopLine");
  const held = await providers.sms.mayNotReach(message.to);
  const whatsAppDelivery =
    providers.whatsapp && !held
      ? await providers.whatsapp.send(
          courtesy.whatsAppBody
            ? { ...courtesy, locale, body: courtesy.whatsAppBody }
            : { ...courtesy, locale },
          { signal: channelSignal(options?.signal) },
        )
      : { status: "not_configured" as const };
  if (whatsAppDelivery.status === "sent") {
    return { channel: "whatsapp", delivery: whatsAppDelivery };
  }
  if (whatsAppDelivery.status === "failed") {
    log("notification.whatsapp_fell_back_to_sms", "warn", {
      httpStatus: whatsAppDelivery.httpStatus,
      errorCode: whatsAppDelivery.errorCode,
      retryable: whatsAppDelivery.retryable,
    });
  }

  const smsDelivery = await providers.sms.send(
    {
      to: message.to,
      body: `${message.body} ${smsStopLine}`,
    },
    { signal: channelSignal(options?.signal) },
  );
  if (smsDelivery.status === "not_configured" && whatsAppDelivery.status === "failed") {
    return { channel: "whatsapp", delivery: whatsAppDelivery };
  }
  return { channel: "sms", delivery: smsDelivery };
}
