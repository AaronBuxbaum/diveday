import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { type DiverLocale, isDiverLocale } from "@/i18n/settings";
import { thrownErrorToken } from "@/lib/platform/error-token";
import { log } from "@/lib/platform/log";
import { safeJson } from "@/lib/platform/safe-json";
import type { CourtesyDelivery, CourtesyMessage, CourtesyProvider } from "./courtesy";
import { smsRecipient } from "./sms";

/**
 * WhatsApp delivery through **Meta's WhatsApp Cloud API**, using each shop's
 * own WhatsApp Business account (docs ADR 20260802-whatsapp-cloud-api-per-shop).
 *
 * Two things make this adapter shaped differently from the SNS/SES ones:
 *
 * 1. **Credentials are per shop, not per deployment.** DiveDay is not the
 *    sender — the dive shop is. So there is no `whatsAppProviderFromEnvironment`
 *    counterpart to `smsProviderFromEnvironment`; a provider is constructed from
 *    a row (`src/db/messages/whatsapp-accounts.ts`) and there are as many live senders as
 *    there are connected shops.
 * 2. **Business-initiated messages must be templates.** WhatsApp only allows
 *    free-form text inside a 24-hour window opened by the *diver* messaging the
 *    shop first. A trip reminder is business-initiated by definition, so every
 *    send here is a pre-approved template — never raw text, no matter how short.
 *
 * Plain `fetch` rather than an SDK: this is an ordinary bearer-token REST call
 * with none of the SigV4 signing that earned the AWS clients their exception to
 * the house style.
 */

/**
 * Pinned rather than floating: Meta versions the Graph API and silently changes
 * behaviour between versions, so an upgrade should be a visible diff with the
 * runbook's compatibility note next to it, not something that happens on its own.
 */
export const GRAPH_API_VERSION = "v23.0";
export const GRAPH_API_ORIGIN = "https://graph.facebook.com";

/** WhatsApp's own cap on a single template body parameter. */
const MAX_PARAMETER_LENGTH = 1024;

export type WhatsAppCredentials = {
  /** Meta's id for the shop's sending number — the path segment of the send endpoint. */
  phoneNumberId: string;
  /** A Meta access token that can send as that number. Sealed at rest; plaintext only here. */
  accessToken: string;
  /** The approved template this shop sends courtesy messages through. */
  templateName: string;
  /** Meta language code of that template, e.g. `en_US`. */
  templateLanguage: string;
};

export type WhatsAppProviderOptions = {
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
  maxAttempts?: number;
};

/**
 * Meta's language codes are not BCP-47: it wants `en_US`/`es_ES` (underscore).
 * Each diver locale DiveDay carries maps to exactly one, which is what lets the
 * settings form prefill a shop's template language from the locale it already
 * chose, and offer the rest as options.
 *
 * Connect submits the template in every language DiveDay writes, so a send
 * picks the diver's own (ADR 20260731-per-person-notification-locale). Meta
 * may still have refused or not yet approved that language: a send it refuses
 * as an unknown template (132001) goes again in the shop's `templateLanguage`.
 */
const META_LANGUAGE_BY_LOCALE: Record<DiverLocale, string> = {
  "en-US": "en_US",
  "es-ES": "es_ES",
};

export function metaLanguageCode(locale: DiverLocale): string {
  return META_LANGUAGE_BY_LOCALE[locale];
}

/** Meta's "no template by this name in this language". */
const TEMPLATE_NOT_FOUND = "132001";

/**
 * The default template name DiveDay documents for shops to create in their own
 * WhatsApp Manager. Stored per shop (not hard-coded at the call site) because a
 * shop whose approval went through under a different name must still work.
 */
export const DEFAULT_WHATSAPP_TEMPLATE_NAME = "diveday_courtesy_update";

/**
 * The recipient as Meta wants it: digits only, no `+`, no separators. Null when
 * the stored phone can't be dialed internationally — the same rule and the same
 * reason as `smsRecipient`: a local "555-1234" has no unambiguous country code,
 * so the message is skipped rather than sent to the wrong person.
 */
export function whatsAppRecipient(phone: string | null | undefined): string | null {
  const e164 = smsRecipient(phone);
  return e164 ? e164.slice(1) : null;
}

/**
 * A string made safe to pass as a template variable. Meta rejects any parameter
 * containing a newline, a tab, or more than four consecutive spaces — so a body
 * that renders fine as an SMS would fail the whole send. Every whitespace run
 * collapses to one space, and the result is capped at Meta's own parameter
 * limit.
 */
export function templateParameter(value: string): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > MAX_PARAMETER_LENGTH
    ? `${collapsed.slice(0, MAX_PARAMETER_LENGTH - 1).trimEnd()}…`
    : collapsed;
}

const sendResponseSchema = z.object({
  messages: z.array(z.object({ id: z.string().min(1) })).min(1),
});

/**
 * Meta's error envelope. Its free-text `message` is not read: it can quote the
 * recipient or the message, and `code`/`error_subcode` already say what failed
 * (issue #2334).
 */
const errorResponseSchema = z.object({
  error: z.object({
    type: z.string().optional(),
    code: z.number().optional(),
    error_subcode: z.number().optional(),
  }),
});

type WhatsAppErrorInfo = {
  retryable: boolean;
  httpStatus?: number;
  errorCode?: string;
  detail?: string;
};

/**
 * Meta reports the useful part in `error.code`, and the HTTP status carries the
 * same retryable/non-retryable split every other adapter here classifies on
 * (429 and 5xx retryable, a request that never got a response retryable,
 * everything else not). That status-based rule already lands the Meta-specific
 * cases correctly — an expired token (190), an unapproved template (132001),
 * and a number not on WhatsApp (131026) are all 400-class and all genuinely
 * not worth retrying — so no per-code table is maintained here.
 */
function errorInfoFromResponse(status: number, rawBody: string): WhatsAppErrorInfo {
  const parsed = errorResponseSchema.safeParse(safeJson(rawBody));
  const error = parsed.success ? parsed.data.error : undefined;
  const code = error?.code;
  const subcode = error?.error_subcode;
  return {
    retryable: status === 429 || status >= 500,
    httpStatus: status,
    errorCode:
      code === undefined ? undefined : subcode === undefined ? `${code}` : `${code}/${subcode}`,
  };
}

async function sleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  try {
    await delay(milliseconds, undefined, { signal });
  } catch (error) {
    if (!(error instanceof Error && error.name === "AbortError")) throw error;
  }
}

function retryDelayMs(attempt: number, random: () => number): number {
  const base = Math.min(4_000, 250 * 2 ** (attempt - 1));
  return base + Math.floor(random() * base);
}

/**
 * One request to Meta's send endpoint with the adapter's retry ladder around
 * it, shared by the template send below and the free-text reply
 * (`whatsAppTextSender`). Never logs the body or the recipient.
 */
async function postWhatsAppMessage(
  endpoint: string,
  accessToken: string,
  body: unknown,
  fetchImpl: typeof fetch,
  options: Required<WhatsAppProviderOptions>,
  signal?: AbortSignal,
): Promise<CourtesyDelivery> {
  for (let attempt = 1; attempt <= options.maxAttempts; attempt += 1) {
    if (signal?.aborted) return { status: "failed", retryable: true, errorCode: "timeout" };
    let info: WhatsAppErrorInfo;
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
      const rawBody = await response.text();
      if (response.ok) {
        const parsed = sendResponseSchema.safeParse(safeJson(rawBody));
        if (!parsed.success) {
          return { status: "failed", retryable: true, errorCode: "invalid_response" };
        }
        return { status: "sent", providerMessageId: parsed.data.messages[0].id };
      }
      info = errorInfoFromResponse(response.status, rawBody);
    } catch (error) {
      info = {
        retryable: true,
        errorCode: "network_error",
        // The cause's code or the class, never the thrown message (issue #2334).
        detail: thrownErrorToken(error),
      };
    }
    if (info.retryable && attempt < options.maxAttempts) {
      await (signal
        ? sleep(retryDelayMs(attempt, options.random), signal)
        : options.sleep(retryDelayMs(attempt, options.random)));
      continue;
    }
    // Never log the body or the recipient — a courtesy message names a
    // diver and their trip, and this line goes wherever logs go.
    log("notification.whatsapp_send_failed", "warn", {
      httpStatus: info.httpStatus,
      errorCode: info.errorCode,
      retryable: info.retryable,
    });
    return { status: "failed", ...info };
  }
  return { status: "failed", retryable: true, errorCode: "retry_exhausted" };
}

function resolvedOptions(
  providerOptions: WhatsAppProviderOptions,
): Required<WhatsAppProviderOptions> {
  return {
    sleep: providerOptions.sleep ?? sleep,
    random: providerOptions.random ?? Math.random,
    maxAttempts: providerOptions.maxAttempts ?? 3,
  };
}

function sendEndpoint(phoneNumberId: string): string {
  return `${GRAPH_API_ORIGIN}/${GRAPH_API_VERSION}/${encodeURIComponent(phoneNumberId)}/messages`;
}

/** WhatsApp's own cap on a free-text message body. */
const MAX_TEXT_LENGTH = 4096;

export interface WhatsAppTextSender {
  sendText(
    message: { to: string; body: string },
    options?: { signal?: AbortSignal },
  ): Promise<CourtesyDelivery>;
}

/**
 * Free-form text — the *reply* a staffer types (ADR 20260907-two-way-inbox),
 * as opposed to the template the courtesy sender uses. Meta only accepts it
 * inside the 24-hour window the diver's own message opened; outside it the
 * send fails with error 131047, which the caller checks *before* sending by
 * asking when the diver last wrote (`whatsAppReplyWindowOpen`) rather than
 * by reading this error afterwards.
 */
export function whatsAppTextSender(
  credentials: Pick<WhatsAppCredentials, "phoneNumberId" | "accessToken">,
  fetchImpl: typeof fetch = fetch,
  providerOptions: WhatsAppProviderOptions = {},
): WhatsAppTextSender {
  const options = resolvedOptions(providerOptions);
  const endpoint = sendEndpoint(credentials.phoneNumberId);
  return {
    async sendText(message, sendOptions) {
      const to = whatsAppRecipient(message.to);
      if (!to) return { status: "failed", retryable: false, errorCode: "invalid_recipient" };
      const text = message.body.trim();
      if (!text) return { status: "failed", retryable: false, errorCode: "empty_body" };
      return postWhatsAppMessage(
        endpoint,
        credentials.accessToken,
        {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to,
          type: "text",
          text: { preview_url: false, body: text.slice(0, MAX_TEXT_LENGTH) },
        },
        fetchImpl,
        options,
        sendOptions?.signal,
      );
    },
  };
}

/**
 * A WhatsApp sender for one shop's connected account.
 *
 * The message body is passed as the template's second variable, with the shop
 * name as the first — so a single approved template
 * (`Hi! An update from {{1}}: {{2}} Reply here with any questions.`) carries every courtesy message DiveDay
 * sends. One template per shop to get approved rather than one per notification
 * kind is the difference between a shop switching this on in an afternoon and
 * abandoning it midway through Meta's review queue.
 */
export function whatsAppProvider(
  credentials: WhatsAppCredentials,
  fetchImpl: typeof fetch = fetch,
  providerOptions: WhatsAppProviderOptions = {},
): CourtesyProvider {
  const options = resolvedOptions(providerOptions);
  const endpoint = sendEndpoint(credentials.phoneNumberId);

  return {
    async send(
      message: CourtesyMessage,
      providerOptions?: { signal?: AbortSignal },
    ): Promise<CourtesyDelivery> {
      const to = whatsAppRecipient(message.to);
      if (!to) {
        return { status: "failed", retryable: false, errorCode: "invalid_recipient" };
      }
      const own = isDiverLocale(message.locale)
        ? metaLanguageCode(message.locale)
        : credentials.templateLanguage;
      const bodyIn = (language: string) => ({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "template",
        template: {
          name: credentials.templateName,
          language: { code: language },
          components: [
            {
              type: "body",
              parameters: [
                { type: "text", text: templateParameter(message.shopName) },
                { type: "text", text: templateParameter(message.body) },
              ],
            },
          ],
        },
      });
      const post = (language: string) =>
        postWhatsAppMessage(
          endpoint,
          credentials.accessToken,
          bodyIn(language),
          fetchImpl,
          options,
          providerOptions?.signal,
        );
      const sent = await post(own);
      return sent.status === "failed" &&
        sent.errorCode?.split("/")[0] === TEMPLATE_NOT_FOUND &&
        own !== credentials.templateLanguage
        ? post(credentials.templateLanguage)
        : sent;
    },
  };
}
