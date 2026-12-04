import { PublishCommand, SNSClient } from "@aws-sdk/client-sns";
import { z } from "zod";
import { log } from "@/lib/platform/log";
import { awsProviderErrorInfo } from "./aws-error-info";
import type { CourtesyDelivery } from "./courtesy";

/**
 * SMS delivery through AWS SNS's direct-to-phone-number `Publish` API — the
 * same seam shape as the SES email provider (`./index.ts`): the SDK handles
 * SigV4 signing and its own retry/backoff, so unlike a fetch-based adapter this
 * needs no hand-rolled request loop (ADR 20260802-sns-sms-adapter). Every send
 * degrades to `not_configured` when the channel's credentials are absent, so
 * booking and reminder flows stay testable and shippable without a texting
 * account configured.
 *
 * SNS has no WhatsApp delivery path of its own. WhatsApp is a separate adapter
 * against Meta's Cloud API (`./whatsapp.ts`) using each shop's own business
 * account, and `./courtesy.ts` owns the rule that picks between the two — this
 * file stays SMS-only (ADR 20260802-whatsapp-cloud-api-per-shop).
 */

export type SmsMessage = {
  /** Recipient in E.164 form, e.g. +13055551234. */
  to: string;
  /** Plain-text body; keep it short — one SMS segment where possible. */
  body: string;
};

/** Shared with the WhatsApp adapter so either can be recorded through the same seam. */
export type SmsDelivery = CourtesyDelivery;

export interface SmsProvider {
  send(message: SmsMessage, options?: { signal?: AbortSignal }): Promise<SmsDelivery>;
  /** False when no SMS credentials are set, so every send is `not_configured`. */
  readonly configured?: boolean;
}

type SmsEnvironment = Readonly<Record<string, string | undefined>>;

const E164 = /^\+[1-9]\d{6,14}$/;

/**
 * The E.164 number to text, or null when the stored phone can't be dialed
 * internationally. Strips spaces, dashes, dots, and parentheses first, but does
 * *not* guess a country code — a local "555-1234" has no unambiguous +country,
 * so callers skip SMS rather than text the wrong number.
 */
export function smsRecipient(phone: string | null | undefined): string | null {
  if (!phone) return null;
  // "+44 (0)20 7946 0958": the bracketed 0 is the domestic trunk prefix, dropped when dialing abroad.
  const cleaned = phone.replace(/\(0\)/g, "").replace(/[\s().-]/g, "");
  return E164.test(cleaned) ? cleaned : null;
}

type SnsConfig = {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Alphanumeric sender label — not supported in every country (notably the US); optional. */
  senderId?: string;
};

/**
 * The exact slice of `SNSClient` this adapter calls, so a test can fake it
 * with a plain object instead of standing up (or mocking) the real SDK client.
 */
export interface SnsPublishClient {
  send(
    command: PublishCommand,
    options?: { abortSignal?: AbortSignal },
  ): Promise<{ MessageId?: string }>;
}

export type SnsProviderOptions = {
  client?: SnsPublishClient;
  maxAttempts?: number;
};

const snsConfigSchema = z.object({
  region: z.string().trim().min(1),
  accessKeyId: z.string().trim().min(1),
  secretAccessKey: z.string().trim().min(1),
  senderId: z.string().trim().min(1).optional(),
});

/**
 * SNS answers a throttled publish with HTTP 400, not 429, so the status alone
 * misses it. The code is `Throttling` on the Query protocol (production,
 * 2026-10-15), `ThrottledException` on SNS's modeled error.
 */
const SNS_THROTTLE_CODES = new Set(["Throttling", "ThrottlingException", "ThrottledException"]);

/** SNS throttles with modeled 400 errors; keep its protocol names provider-specific. */
function snsErrorInfo(error: unknown) {
  return awsProviderErrorInfo(error, SNS_THROTTLE_CODES);
}

/**
 * SMS sending via AWS SNS (ADR 20260802-sns-sms-adapter). Dormant until its
 * credentials are set; see `smsProviderFromEnvironment`.
 */
/**
 * **A text in GSM-7, where the words allow it** (notifications-08). The bundles
 * spell the apostrophe `’`, ranges take `–`, titles `—`, forecasts `°`, and the
 * formatters bind dates with a no-break space. None is in GSM-7, and one of
 * them sends the whole text as UCS-2: 67 characters a part instead of 153, so a
 * night-before text went out in six to ten bubbles. A text does not set type,
 * so the transport folds them to their plain forms, Spanish accents included.
 */
const SMS_FOLDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/[\u00A0\u202F\u2007\u2009]/g, " "],
  [/[\u2018\u2019\u02BC]/g, "'"],
  [/[\u201C\u201D]/g, '"'],
  [/[\u2013\u2014\u2212]/g, "-"],
  [/\u2026/g, "..."],
  [/\u00B0/g, ""],
  // Spanish accents outside GSM-7 (é, ñ, ü and ¿ are inside it): an unaccented
  // vowel reads fine in a text, and one á would bill the whole text as UCS-2.
  [/á/g, "a"],
  [/í/g, "i"],
  [/ó/g, "o"],
  [/ú/g, "u"],
  [/Á/g, "A"],
  [/Í/g, "I"],
  [/Ó/g, "O"],
  [/Ú/g, "U"],
];

export function smsPlainText(body: string): string {
  return SMS_FOLDS.reduce((text, [pattern, plain]) => text.replace(pattern, plain), body);
}

const GSM7_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
);
const GSM7_EXTENSION = new Set("^{}\\[~]|€\f");

/** How a carrier will split this body: its encoding and how many parts it bills. */
export function smsSegments(body: string): { encoding: "gsm7" | "ucs2"; segments: number } {
  let septets = 0;
  for (const char of body) {
    if (GSM7_BASIC.has(char)) septets += 1;
    else if (GSM7_EXTENSION.has(char)) septets += 2;
    else {
      // UTF-16 code units: an emoji is two.
      const units = body.length;
      return { encoding: "ucs2", segments: units <= 70 ? 1 : Math.ceil(units / 67) };
    }
  }
  return { encoding: "gsm7", segments: septets <= 160 ? 1 : Math.ceil(septets / 153) };
}

export function snsSmsProvider(config: SnsConfig, options: SnsProviderOptions = {}): SmsProvider {
  const client: SnsPublishClient =
    options.client ??
    new SNSClient({
      region: config.region,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      // The cron texts a batch in a row and SNS answers a burst with
      // `Throttling` (shop-tick, 2026-11-04). Adaptive mode paces the client
      // itself once SNS throttles, instead of retrying at full speed into the
      // same limit; a send still throttled after the attempts is retryable and
      // the next tick sends it (only a `sent` row settles a reminder).
      retryMode: "adaptive",
      maxAttempts: options.maxAttempts ?? 5,
    });
  return {
    async send(message, providerOptions) {
      try {
        const result = await client.send(
          new PublishCommand({
            PhoneNumber: message.to,
            Message: smsPlainText(message.body),
            MessageAttributes: {
              "AWS.SNS.SMS.SMSType": { DataType: "String", StringValue: "Transactional" },
              ...(config.senderId
                ? {
                    "AWS.SNS.SMS.SenderID": { DataType: "String", StringValue: config.senderId },
                  }
                : {}),
            },
          }),
          ...(providerOptions?.signal ? [{ abortSignal: providerOptions.signal }] : []),
        );
        if (!result.MessageId) {
          return { status: "failed", retryable: true, errorCode: "invalid_response" };
        }
        return { status: "sent", providerMessageId: result.MessageId };
      } catch (error) {
        const info = snsErrorInfo(error);
        log("notification.sns_sms_send_failed", "warn", info);
        return { status: "failed", ...info };
      }
    },
  };
}

const disabledSmsProvider: SmsProvider = {
  configured: false,
  async send() {
    return { status: "not_configured" };
  },
};

export function smsProviderFromEnvironment(
  env: SmsEnvironment = process.env,
  options: SnsProviderOptions = {},
): SmsProvider {
  const config = snsConfigSchema.safeParse({
    region: env.SNS_AWS_REGION,
    accessKeyId: env.SNS_AWS_ACCESS_KEY_ID,
    secretAccessKey: env.SNS_AWS_SECRET_ACCESS_KEY,
    senderId: env.SNS_SENDER_ID,
  });
  return config.success ? snsSmsProvider(config.data, options) : disabledSmsProvider;
}
