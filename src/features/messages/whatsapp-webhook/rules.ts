import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { type ProviderEmailStatus, timestampFrom } from "@/lib/messages/notifications/index";

/**
 * Meta's WhatsApp delivery webhook: signature verification and event parsing
 * (docs ADR 20260802-whatsapp-embedded-signup).
 *
 * This endpoint exists *because* onboarding moved to Embedded Signup. Meta
 * delivers webhooks per Meta app, signed with that app's secret — so under the
 * old paste-your-own-credentials flow each shop's events were signed with a
 * secret DiveDay never held, and a single endpoint could not verify any of
 * them. Embedded Signup subscribes every shop's WhatsApp Business Account to
 * **DiveDay's** app, so all of it arrives here under one secret.
 *
 * Hand-verified against Meta's `X-Hub-Signature-256` scheme rather than through
 * an SDK, the same call already made for SNS message signing (`./sns.ts`) and
 * Stripe (`src/features/money/payments/webhook.ts`). Fails closed: an invalid signature,
 * or a missing secret, never reaches event handling.
 */

export type WhatsAppWebhookVerification =
  | { status: "verified" }
  | { status: "not_configured" }
  | { status: "invalid_signature" };

/**
 * Verify the raw request body against `X-Hub-Signature-256`.
 *
 * **The raw body, before any JSON parse.** Meta signs the exact bytes it sent,
 * and re-serializing a parsed object changes them — key order, whitespace, and
 * unicode escaping all differ — so a round-tripped payload never matches even
 * when it is completely genuine.
 */
export function verifyWhatsAppSignature(
  payload: string,
  signatureHeader: string | null,
  appSecret: string | undefined,
): WhatsAppWebhookVerification {
  if (!appSecret) return { status: "not_configured" };
  if (!signatureHeader?.startsWith("sha256=")) return { status: "invalid_signature" };

  const expected = createHmac("sha256", appSecret).update(payload, "utf8").digest("hex");
  const candidate = signatureHeader.slice("sha256=".length);
  // Compared as bytes of equal length; a length mismatch short-circuits because
  // timingSafeEqual throws on differing lengths rather than returning false.
  const expectedBytes = Buffer.from(expected, "hex");
  const candidateBytes = Buffer.from(candidate, "hex");
  if (expectedBytes.length === 0 || expectedBytes.length !== candidateBytes.length) {
    return { status: "invalid_signature" };
  }
  return timingSafeEqual(expectedBytes, candidateBytes)
    ? { status: "verified" }
    : { status: "invalid_signature" };
}

/**
 * Meta's one-time subscription handshake: it GETs the endpoint with a token it
 * was configured with and expects the challenge echoed back verbatim.
 *
 * Returns the challenge to echo, or null to refuse. Compared in constant time
 * for the same reason the signature is — the verify token is a shared secret,
 * and an endpoint that leaks it through response timing hands an attacker the
 * ability to pass this handshake.
 */
export function whatsAppChallengeResponse(
  params: URLSearchParams,
  verifyToken: string | undefined,
): string | null {
  if (!verifyToken) return null;
  if (params.get("hub.mode") !== "subscribe") return null;
  const presented = params.get("hub.verify_token");
  const challenge = params.get("hub.challenge");
  if (!presented || !challenge) return null;
  const expected = Buffer.from(verifyToken, "utf8");
  const candidate = Buffer.from(presented, "utf8");
  if (expected.length !== candidate.length || !timingSafeEqual(expected, candidate)) return null;
  return challenge;
}

/**
 * WhatsApp's statuses mapped onto the provider-status enum already persisted
 * for email (`notification_provider_status`).
 *
 * `read` is deliberately absent. DiveDay does not record opens for email — the
 * same judgement applies here, and a read receipt is not something a shop needs
 * to chase. It reduces to an ignored event rather than a new enum value.
 */
const PROVIDER_STATUS_BY_WHATSAPP_STATUS: Record<string, ProviderEmailStatus | undefined> = {
  sent: "sent",
  delivered: "delivered",
  failed: "failed",
};

const pricingSchema = z.object({
  billable: z.boolean().optional().catch(undefined),
  pricing_model: z.enum(["PMP", "CBP"]).optional().catch(undefined),
  category: z
    .enum([
      "marketing",
      "utility",
      "authentication",
      "authentication-international",
      "authentication_international",
      "marketing_lite",
      "service",
      "referral_conversion",
    ])
    .optional()
    .catch(undefined),
  type: z
    .enum(["regular", "free_customer_service", "free_entry_point", "free_group_customer_service"])
    .optional()
    .catch(undefined),
});

const statusSchema = z.object({
  id: z.string().min(1),
  status: z.string().min(1),
  timestamp: z.string().optional(),
  pricing: z.unknown().optional(),
  errors: z
    .array(
      z.object({
        code: z.number().optional(),
        title: z.string().optional(),
        message: z.string().optional(),
        error_data: z.object({ details: z.string().optional() }).optional(),
      }),
    )
    .optional(),
});

/**
 * One message a diver sent to the shop's number. Meta's `type` names the
 * shape; `text.body` is the only field whose bytes are kept. A media message
 * (image, document, audio, video, sticker) carries an id to fetch the file
 * by, which this deliberately never does — the row records that something
 * arrived and its caption, and the bytes stay with Meta (ADR
 * 20260907-two-way-inbox).
 */
const inboundMessageSchema = z
  .object({
    id: z.string().min(1),
    from: z.string().min(1),
    timestamp: z.string().optional(),
    type: z.string().min(1),
    text: z.object({ body: z.string() }).optional(),
    image: z.object({ caption: z.string().optional() }).loose().optional(),
    document: z.object({ caption: z.string().optional() }).loose().optional(),
    video: z.object({ caption: z.string().optional() }).loose().optional(),
    audio: z.object({}).loose().optional(),
    sticker: z.object({}).loose().optional(),
  })
  .loose();

const MEDIA_TYPES = new Set(["image", "document", "video", "audio", "sticker"]);

const payloadSchema = z.object({
  entry: z
    .array(
      z.object({
        /**
         * The WhatsApp Business Account the events belong to. Not the tenant
         * key (H-20260916-may-dive-chain-share): a chain may share one, so it only has to agree with the
         * row of the number the change names.
         */
        id: z.string().min(1).optional(),
        changes: z
          .array(
            z.object({
              value: z
                .object({
                  /**
                   * The number the change belongs to. `phone_number_id` is
                   * the tenant key (H-20260916-may-dive-chain-share): one WABA may hold several shops'
                   * numbers, and only the number says whose event it is.
                   */
                  metadata: z
                    .object({ phone_number_id: z.string().min(1).optional() })
                    .loose()
                    .optional(),
                  statuses: z.array(statusSchema).optional(),
                  messages: z.array(inboundMessageSchema).optional(),
                })
                .loose(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
});

export type WhatsAppDeliveryEvent = {
  /**
   * The WABA that produced this event, or null when Meta did not name one.
   *
   * Carried so the caller can check it against the row of the number below,
   * which is what resolves the event to a shop (H-20260916-may-dive-chain-share).
   */
  wabaId: string | null;
  /**
   * The phone number id the event belongs to (`value.metadata`), or null when
   * Meta named none — **the tenant key** (H-20260916-may-dive-chain-share). A chain may share one WABA
   * across shops, so the WABA is never the answer, only a check on the
   * number's row; an event with no number is dropped.
   */
  phoneNumberId: string | null;
  providerMessageId: string;
  status: ProviderEmailStatus;
  /** Meta's own explanation for a failure, when it gave one. */
  detail: string | null;
  occurredAt: Date;
  /** Absent or unrecognized metadata stays unknown, never inferred from a template. */
  pricing?: {
    billable: boolean | null;
    model: string | null;
    category: string | null;
    type: string | null;
  };
  /** Cost accounting cannot put a missing timestamp in today's billing period. */
  deliveryTimestampValid?: boolean;
};

/**
 * Every delivery outcome in a verified payload.
 *
 * A batch can carry several, and an inbound *message* (a diver replying) rides
 * the same `messages` webhook field — `parseWhatsAppInboundMessages` below
 * reads those; this reads only the statuses. Anything unparseable is skipped
 * rather than failing the batch: Meta retries a non-2xx, and one malformed
 * entry must not buy an endless redelivery of the good ones.
 */
export function parseWhatsAppDeliveryEvents(payload: string, now: Date): WhatsAppDeliveryEvent[] {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(payload);
  } catch {
    return [];
  }
  const body = payloadSchema.safeParse(parsedJson);
  if (!body.success) return [];

  const events: WhatsAppDeliveryEvent[] = [];
  for (const entry of body.data.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const status of change.value.statuses ?? []) {
        const mapped = PROVIDER_STATUS_BY_WHATSAPP_STATUS[status.status];
        if (!mapped) continue;
        events.push({
          wabaId: entry.id ?? null,
          phoneNumberId: change.value.metadata?.phone_number_id ?? null,
          providerMessageId: status.id,
          status: mapped,
          detail: failureDetail(status.errors),
          occurredAt: timestampFrom([status.timestamp], now, "epoch-seconds"),
          deliveryTimestampValid: Boolean(
            status.timestamp &&
              /^\d+$/.test(status.timestamp) &&
              Number.isFinite(new Date(Number(status.timestamp) * 1000).getTime()),
          ),
          pricing: parsedPricing(status.pricing),
        });
      }
    }
  }
  return events;
}

export type WhatsAppInboundMessage = {
  /** The WABA the message arrived at — checked against the number's row, never the tenant key. */
  wabaId: string | null;
  /** The shop number it was sent to — the tenant key (H-20260916-may-dive-chain-share), resolved to a shop by the caller. */
  phoneNumberId: string | null;
  providerMessageId: string;
  /** Digits only, as Meta reports the sender. */
  from: string;
  /** What they typed, or a media caption; empty for a bare attachment. */
  body: string;
  /** How many attachments rode with it: 1 for a media message, 0 for text. */
  mediaCount: number;
  receivedAt: Date;
};

/**
 * Every message a diver sent in a verified payload (ADR 20260907-two-way-inbox).
 *
 * Text is kept; media is counted and its caption kept, never fetched. Anything
 * else Meta can carry — a location, a contact card, a reaction, an interactive
 * button reply, a message the diver deleted (`unsupported`) — is skipped: none
 * of those is a sentence a staffer can answer, and a row saying "something
 * arrived" with nothing to read would only make the inbox longer. Same
 * skip-not-throw posture as the statuses, for the same redelivery reason.
 */
export function parseWhatsAppInboundMessages(payload: string, now: Date): WhatsAppInboundMessage[] {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(payload);
  } catch {
    return [];
  }
  const body = payloadSchema.safeParse(parsedJson);
  if (!body.success) return [];

  const messages: WhatsAppInboundMessage[] = [];
  for (const entry of body.data.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const message of change.value.messages ?? []) {
        if (message.type === "text") {
          const text = message.text?.body?.trim();
          if (!text) continue;
          messages.push({
            wabaId: entry.id ?? null,
            phoneNumberId: change.value.metadata?.phone_number_id ?? null,
            providerMessageId: message.id,
            from: message.from,
            body: text,
            mediaCount: 0,
            receivedAt: timestampFrom([message.timestamp], now, "epoch-seconds"),
          });
        } else if (MEDIA_TYPES.has(message.type)) {
          const caption =
            message.image?.caption ?? message.document?.caption ?? message.video?.caption ?? "";
          messages.push({
            wabaId: entry.id ?? null,
            phoneNumberId: change.value.metadata?.phone_number_id ?? null,
            providerMessageId: message.id,
            from: message.from,
            body: caption.trim(),
            mediaCount: 1,
            receivedAt: timestampFrom([message.timestamp], now, "epoch-seconds"),
          });
        }
      }
    }
  }
  return messages;
}

function failureDetail(errors: z.infer<typeof statusSchema>["errors"]): string | null {
  const first = errors?.[0];
  if (!first) return null;
  // Meta's numeric code and its title, the generic bucket ("Message
  // undeliverable"); the code is what Meta's error reference is indexed by.
  // Never `error_data.details` or `message`: they are free prose that can
  // quote the recipient or the message, and this is stored on the delivery
  // row (security review of issue #2531).
  const parts = [first.code?.toString(), first.title?.slice(0, 120)].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : null;
}

function parsedPricing(value: unknown): NonNullable<WhatsAppDeliveryEvent["pricing"]> {
  const parsed = pricingSchema.safeParse(value);
  return {
    billable: parsed.success ? (parsed.data.billable ?? null) : null,
    model: parsed.success ? (parsed.data.pricing_model ?? null) : null,
    category: parsed.success ? (parsed.data.category ?? null) : null,
    type: parsed.success ? (parsed.data.type ?? null) : null,
  };
}
