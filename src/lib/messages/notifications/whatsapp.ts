import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { type DiverLocale, isDiverLocale } from "@/i18n/settings";
import { thrownErrorToken } from "@/lib/platform/error-token";
import { log } from "@/lib/platform/log";
import { safeJson } from "@/lib/platform/safe-json";
import type { CourtesyDelivery, CourtesyMessage, CourtesyProvider } from "./courtesy";
import { smsRecipient } from "./sms";

/**
 * WhatsApp delivery through Meta's Cloud API on each shop's own account (ADR
 * 20260802-whatsapp-cloud-api-per-shop): credentials are per shop row, and business-initiated sends
 * are always approved templates. Plain `fetch`: a bearer-token REST call.
 */

/** Pinned: Meta changes behaviour between Graph versions, so an upgrade is a visible diff. */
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
 * Meta language codes (`en_US`) per diver locale (ADR 20260731-per-person-notification-locale). A send
 * Meta refuses as an unknown template (132001) retries in the shop's `templateLanguage`.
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

/** The default template name shops create; stored per shop since approvals may use another. */
export const DEFAULT_WHATSAPP_TEMPLATE_NAME = "diveday_courtesy_update";

/** Digits only, or null when the phone is not internationally dialable (as `smsRecipient`). */
export function whatsAppRecipient(phone: string | null | undefined): string | null {
  const e164 = smsRecipient(phone);
  return e164 ? e164.slice(1) : null;
}

/** Safe as a template variable: Meta rejects newlines, tabs and long space runs, so whitespace collapses; capped. */
export function templateParameter(value: string): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > MAX_PARAMETER_LENGTH
    ? `${collapsed.slice(0, MAX_PARAMETER_LENGTH - 1).trimEnd()}…`
    : collapsed;
}

const sentMessageSchema = z.object({ id: z.string().min(1) });
const sendResponseSchema = z.object({
  messages: z.tuple([sentMessageSchema], sentMessageSchema),
});

/** Meta's error envelope; free-text `message` is never read (it can quote the recipient). */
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

/** Classified on HTTP status like every adapter (429/5xx/no response retryable); Meta's 400-class codes are not. */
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

/** One send request with the retry ladder, shared by template and free-text sends. Never logs body or recipient. */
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
        detail: thrownErrorToken(error),
      };
    }
    if (info.retryable && attempt < options.maxAttempts) {
      await (signal
        ? sleep(retryDelayMs(attempt, options.random), signal)
        : options.sleep(retryDelayMs(attempt, options.random)));
      continue;
    }
    // Never log the body or recipient.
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
 * Free-form reply text (ADR 20260907-two-way-inbox), accepted only inside the diver's 24-hour window;
 * the caller checks `whatsAppReplyWindowOpen` first.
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
 * A WhatsApp sender for one shop: the shop name and body fill one approved template
 * (`Hi! An update from {{1}}: {{2}} Reply here with any questions.`) for every courtesy kind.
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
