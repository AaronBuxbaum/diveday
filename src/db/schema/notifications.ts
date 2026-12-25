import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgSequence,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { MESSAGE_CHANNELS } from "@/lib/messages/channels";
import { ONCE_ONLY_LIVE_PREDICATE } from "@/lib/messages/once-only-delivery-kinds";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { contactAddressCheck, emailCheck } from "./email-check";
import { jsonOf } from "./json";

/**
 * A one-time bearer link proving a shop controls the front-desk address it typed; it goes to
 * that address only. A resend leaves earlier links working; consuming is one-time and it expires.
 * `email` is the address vouched for, so a confirm after a change is a no-op.
 */
export const shopContactEmailConfirmationTokens = pgTable(
  "shop_contact_email_confirmation_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /** Compared against `shops.contact_email` at consume time. */
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("shop_contact_email_confirmation_tokens_shop_idx").on(table.shopId),
    emailCheck("shop_contact_email_confirmation_tokens_email_canonical", table.email),
  ],
);

export const notificationKind = pgEnum("notification_kind", [
  "booking_confirmation",
  "waiver_request",
  // A link to a cold-typed address matching a diver on file (H-20260906-diveday-fill-already-knows);
  // the delivery row keeps it to one.
  "booking_handoff",
  // A replacement for an aged-out trip-prep link, sent to the address on the booking.
  "readiness_link",
  // One delivery row per booking per cadence, so each cadence sends at most once.
  "trip_reminder_7d",
  "trip_reminder_24h",
  // Sent once per booking, at least four hours after the trip ends.
  "trip_recap",
  // ADR 20260804-blowout-cascade.
  "trip_blowout",
  // Sent per booking when the minimum-head-count sweep cancels a short departure.
  "trip_minimum_not_met",
  "booking_cancelled",
  "trip_rescheduled",
  // A staff seating's ready link texted to the diver: one row per text, so the SMS receipt can
  // mark it failed and the roster offers the counter QR.
  "seat_text",
]);

/**
 * A courtesy text rides beside its email as a row of its own, so an SMS receipt has a message
 * id to land on.
 */
export const notificationChannel = pgEnum("notification_channel", MESSAGE_CHANNELS);

export const notificationDeliveryStatus = pgEnum("notification_delivery_status", [
  "sent",
  "failed",
  "not_configured",
]);
export type NotificationDeliveryStatus = (typeof notificationDeliveryStatus.enumValues)[number];

/** Durable retry state for transient provider failures. */
export const notificationQueueStatus = pgEnum("notification_queue_status", [
  "queued",
  "processing",
  "sent",
  "failed",
]);

/**
 * What the provider later said happened; `notification_delivery_status` only records whether our
 * send call succeeded (20260803-ses-sole-email-provider). Null until an event arrives.
 */
export const notificationProviderStatus = pgEnum("notification_provider_status", [
  "sent",
  "delivered",
  "delivery_delayed",
  "bounced",
  "complained",
  "failed",
  "suppressed",
]);
export type NotificationProviderStatus = (typeof notificationProviderStatus.enumValues)[number];

/**
 * One row per send about a booking; a kind's latest status is its newest row
 * (`latestDeliveryOnly`). Once-only kinds keep one row per booking, and a retry updates it.
 */
export const notificationDeliveries = pgTable(
  "notification_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    bookingId: uuid("booking_id").notNull(),
    kind: notificationKind("kind").notNull(),
    channel: notificationChannel("channel").notNull().default("email"),
    status: notificationDeliveryStatus("status").notNull(),
    providerMessageId: text("provider_message_id"),
    /** Null until the provider reports. */
    providerStatus: notificationProviderStatus("provider_status"),
    providerStatusAt: timestamp("provider_status_at", { withTimezone: true }),
    /** Shown to staff verbatim. */
    providerDetail: text("provider_detail"),
    /** HTTP-level explanation from our send attempt, before provider webhooks exist. */
    sendHttpStatus: integer("send_http_status"),
    sendErrorCode: text("send_error_code"),
    sendError: text("send_error"),
    attemptedAt: timestamp("attempted_at", { withTimezone: true }).notNull(),
    /**
     * Set when a moved departure re-armed this once-only reminder; the row stays as the record of
     * the old date, outside the once-only index.
     */
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("notification_deliveries_once_only_unique")
      .on(table.bookingId, table.kind, table.channel)
      .where(sql.raw(ONCE_ONLY_LIVE_PREDICATE)),
    index("notification_deliveries_booking_kind_attempted_idx").on(
      table.bookingId,
      table.kind,
      table.attemptedAt,
    ),
    index("notification_deliveries_shop_status_attempted_idx").on(
      table.shopId,
      table.status,
      table.attemptedAt,
    ),
    // The webhook's only entry point.
    index("notification_deliveries_provider_message_idx").on(table.providerMessageId),
    sameShopKey(table.shopId, table.bookingId, bookings),
    uniqueIndex("notification_deliveries_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * Every bounce and complaint SES reported, one row per recipient, for DiveDay's own debugging.
 * `shop_id` is the send's `diveday_shop` tag, null for DiveDay's own mail. Addresses are in
 * clear, so retention is short (`RETENTION_DAYS.email_bounces`) and erasure sweeps by address.
 */
export const emailBounces = pgTable(
  "email_bounces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id").references(() => shops.id, { onDelete: "cascade" }),
    providerMessageId: text("provider_message_id").notNull(),
    event: text("event").notNull(),
    recipient: text("recipient").notNull(),
    /** SES's `bounceType`: `Permanent`, `Transient` or `Undetermined`. */
    bounceType: text("bounce_type"),
    /** SES's `bounceSubType`, such as `General`, `NoEmail` or `MailboxFull`. */
    bounceSubType: text("bounce_sub_type"),
    /** The SMTP codes from the diagnostic (`550 5.1.1`), never its free text. */
    smtpStatus: text("smtp_status"),
    /** The complaint's feedback type (`abuse`), when the mailbox provider gave one. */
    complaintType: text("complaint_type"),
    /** The `diveday_kind` tag. */
    kind: text("kind"),
    /** The `diveday_purpose` tag, for a kind that serves several readers. */
    purpose: text("purpose"),
    /**
     * The `diveday_sender` tag; null for mail nobody pressed a button for.
     */
    sentByPersonId: uuid("sent_by_person_id").references(() => peopleWithRemoved.id, {
      onDelete: "set null",
    }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // SNS delivers at least once.
    uniqueIndex("email_bounces_event_unique").on(
      table.providerMessageId,
      table.recipient,
      table.event,
    ),
    index("email_bounces_occurred_idx").on(table.occurredAt),
    index("email_bounces_recipient_idx").on(table.recipient),
    // The erasure and a merge look rows up by sender.
    index("email_bounces_sent_by_idx").on(table.sentByPersonId),
    emailCheck("email_bounces_recipient_canonical", table.recipient),
    check("email_bounces_event_check", sql`${table.event} in ('bounce', 'complaint')`),
    sameShopKey(table.shopId, table.sentByPersonId, peopleWithRemoved),
  ],
);

export type EmailBounce = typeof emailBounces.$inferSelect;

/**
 * Retryable outbound notifications: the validated application payload, so a later worker renders
 * it again behind a stable idempotency key.
 */
export const notificationSendQueue = pgTable(
  "notification_send_queue",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    /**
     * The queued notification, **sealed** (`secret-box.ts`): its capability URLs carry raw bearer
     * tokens, which exist nowhere else in this database. Null once finished, except the two `failed`
     * paths noted below; a queued or processing row always carries it.
     */
    payloadSealed: text("payload_sealed"),
    /**
     * Lifted out of the sealed payload so erasure and merge can match on typed columns. Unindexed:
     * erasure is rare. Why: `docs/engineering/code-notes/db-schema-notifications.md`, "recipientEmail".
     */
    recipientEmail: text("recipient_email"),
    subjectEmail: text("subject_email"),
    subjectPhone: text("subject_phone"),
    bookingId: uuid("booking_id"),
    recipientPersonId: uuid("recipient_person_id"),
    recipientTripId: uuid("recipient_trip_id"),
    /**
     * **A held send** (ADR 20260906-before-you-ask): tapped, not yet left, the row Undo takes back.
     * Ids only, joined when the hold drains at `next_attempt_at`. Carries this or `payload_sealed`,
     * never both. Never retried: a lapsed `processing` claim settles `failed` (`held_send_interrupted`),
     * as some divers may already have it.
     */
    intent: jsonOf("intent", z.looseObject({ kind: z.string() })),
    /** Who tapped Send; null once the row settles. */
    actorPersonId: uuid("actor_person_id").references(() => peopleWithRemoved.id, {
      onDelete: "set null",
    }),
    status: notificationQueueStatus("status").notNull().default("queued"),
    /** Incremented at the claim. */
    attempts: integer("attempts").notNull().default(0),
    /**
     * The passes that found the payload unreadable and parked the row: a restored key's wait is
     * counted here, and provider retries are `attempts - recovery_attempts`.
     */
    recoveryAttempts: integer("recovery_attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lockToken: uuid("lock_token"),
    providerMessageId: text("provider_message_id"),
    httpStatus: integer("http_status"),
    errorCode: text("error_code"),
    lastError: text("last_error"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    index("notification_send_queue_due_idx").on(
      table.status,
      table.nextAttemptAt,
      table.lockedUntil,
    ),
    index("notification_send_queue_shop_status_idx").on(table.shopId, table.status),
    emailCheck("notification_send_queue_recipient_email_canonical", table.recipientEmail),
    emailCheck("notification_send_queue_subject_email_canonical", table.subjectEmail),
    check(
      "notification_send_queue_one_payload",
      sql`${table.intent} is null or ${table.payloadSealed} is null`,
    ),
    sameShopKey(table.shopId, table.actorPersonId, peopleWithRemoved),
  ],
);

/**
 * A keyed claim with an expiry (`next_allowed_at`), used by the usage alert and the founder
 * digest. The name is historical.
 */
export const notificationRateLimitState = pgTable("notification_rate_limit_state", {
  key: text("key").primaryKey(),
  nextAllowedAt: timestamp("next_allowed_at", { withTimezone: true }).notNull(),
});

/**
 * The channel a diver wrote back on (ADR 20260907-two-way-inbox). `sms` is written by nothing yet.
 */
export const inboundChannel = pgEnum("inbound_channel", [
  "email",
  "sms",
  "whatsapp",
  /**
   * The diver's own booking page's "Ask to move" (H-20261014-ask-to-move); a reply composer never
   * targets it.
   */
  "page",
]);

/**
 * What a one-word reply was asking for (ADR 20260909-reply-keywords). Null is a message written
 * in sentences.
 */
export const inboundKeywordIntent = pgEnum("inbound_keyword_intent", [
  "cancel",
  "move",
  "confirm",
  /** `LATE`: the diver is running late. */
  "late",
]);
export type InboundKeywordIntent = (typeof inboundKeywordIntent.enumValues)[number];

/**
 * A message a diver sent to the shop (ADR 20260907-two-way-inbox). Why:
 * `docs/engineering/code-notes/db-schema-notifications.md`, "inboundMessages".
 */
export const messageThreadSeq = pgSequence("message_thread_seq");

const messageThreadPosition = () =>
  bigint("thread_seq", { mode: "number" }).notNull().default(sql`nextval('message_thread_seq')`);

export const inboundMessages = pgTable(
  "inbound_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /** Null for an unknown sender. */
    personId: uuid("person_id"),
    channel: inboundChannel("channel").notNull(),
    /** An email, or WhatsApp's digits-only number. */
    fromAddress: text("from_address").notNull(),
    subject: text("subject"),
    body: text("body").notNull(),
    /**
     * Recorded, never fetched: the bytes stay with the provider.
     */
    mediaCount: integer("media_count").notNull().default(0),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    threadSeq: messageThreadPosition(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    providerMessageId: text("provider_message_id").notNull(),
    /**
     * The inbound email's `Message-ID`; a reply's `In-Reply-To` points here so it threads.
     * `provider_message_id` is what makes a redelivery a no-op.
     */
    emailMessageId: text("email_message_id"),
    inReplyToDeliveryId: uuid("in_reply_to_delivery_id").references(
      () => notificationDeliveries.id,
      { onDelete: "set null" },
    ),
    /**
     * ADR 20260909-reply-keywords; null for nearly every message.
     */
    keywordIntent: inboundKeywordIntent("keyword_intent"),
    /**
     * Set when the diver named the seat (H-20261014-ask-to-move); otherwise read off open bookings.
     */
    bookingId: uuid("booking_id"),
    /**
     * Whether the channel vouched for `from_address`: WhatsApp always, email only on DMARC or aligned
     * SPF. False by default, so a forgetful writer never pages staff.
     */
    senderAuthenticated: boolean("sender_authenticated").notNull().default(false),
    /**
     * SES did not pass it as not-spam. Filed anyway, but it never pages staff or counts as waiting.
     */
    spamFlagged: boolean("spam_flagged").notNull().default(false),
    /**
     * **What Claude read in it** (ADR 20261018-claude-assists), stored once; null until the assist
     * runs. `assist_intent` only orders and labels: a cancellation still goes through the reply
     * keyword confirm (ADR 20260909-reply-keywords). The translation is erased with the body.
     */
    assistIntent: text("assist_intent"),
    assistUrgent: boolean("assist_urgent"),
    assistLanguage: text("assist_language"),
    assistTranslation: text("assist_translation"),
    assistTranslatedTo: text("assist_translated_to"),
    /** Whether or not it found anything. */
    assistedAt: timestamp("assisted_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // Person first, so deleting a person probes this FK by index (`people-fk-indexes.test.ts`).
    index("inbound_messages_person_id_idx").on(table.personId),
    uniqueIndex("inbound_messages_channel_provider_message_unique").on(
      table.channel,
      table.providerMessageId,
    ),
    index("inbound_messages_shop_received_idx")
      .on(table.shopId, table.receivedAt)
      .where(sql`${table.deletedAt} is null`),
    index("inbound_messages_shop_unanswered_idx")
      .on(table.shopId)
      .where(sql`${table.deletedAt} is null and ${table.answeredAt} is null`),
    index("inbound_messages_shop_person_received_idx").on(
      table.shopId,
      table.personId,
      table.receivedAt,
    ),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.inReplyToDeliveryId, notificationDeliveries),
    contactAddressCheck("inbound_messages_from_address_canonical", table.fromAddress),
    uniqueIndex("inbound_messages_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * What a staffer wrote back, on the diver's channel (ADR 20260907-two-way-inbox). Keyed by person
 * and message, not booking and kind, so not a `notification_deliveries` row.
 */
export const staffReplies = pgTable(
  "staff_replies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id").notNull(),
    /** Null once that message is gone, or for a reply started cold. */
    inboundMessageId: uuid("inbound_message_id").references(() => inboundMessages.id, {
      onDelete: "set null",
    }),
    channel: inboundChannel("channel").notNull(),
    toAddress: text("to_address").notNull(),
    body: text("body").notNull(),
    locale: text("locale").notNull(),
    /**
     * **Null when DiveDay answered on the shop's behalf** (ADR 20260909-reply-keywords): no synthetic
     * person is invented.
     */
    sentByPersonId: uuid("sent_by_person_id"),
    status: notificationDeliveryStatus("status").notNull(),
    providerMessageId: text("provider_message_id"),
    sendErrorCode: text("send_error_code"),
    sendError: text("send_error"),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    threadSeq: messageThreadPosition(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // Person first, so deleting a person probes this FK by index (`people-fk-indexes.test.ts`).
    index("staff_replies_person_id_idx").on(table.personId),
    index("staff_replies_shop_person_sent_idx").on(table.shopId, table.personId, table.sentAt),
    index("staff_replies_inbound_message_idx").on(table.inboundMessageId),
    contactAddressCheck("staff_replies_to_address_canonical", table.toAddress),
    sameShopKey(table.shopId, table.sentByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.inboundMessageId, inboundMessages),
  ],
);

/**
 * A shop's own WhatsApp Business sender (ADR 20260802-whatsapp-cloud-api-per-shop). One row per
 * shop; disconnecting deletes it, because the token is a live credential.
 */
export const shopWhatsappAccounts = pgTable(
  "shop_whatsapp_accounts",
  {
    shopId: uuid("shop_id")
      .primaryKey()
      .references(() => shops.id),
    /**
     * Meta's id for the sending number and **the tenant key for everything inbound**
     * (H-20260916-may-dive-chain-share); the unique index gives `shopIdForWhatsAppEvent` one answer.
     */
    phoneNumberId: text("phone_number_id").notNull(),
    displayPhoneNumber: text("display_phone_number"),
    /**
     * Shared across shops on purpose (H-20260916-may-dive-chain-share) and never the tenant key: an
     * event naming a WABA is placed only via its number's row.
     */
    wabaId: text("waba_id"),
    /**
     * Sealed (`secret-box.ts`): a token here can send as the shop, so a dump must not suffice.
     */
    accessTokenSealed: text("access_token_sealed").notNull(),
    /**
     * The registration PIN DiveDay generated, sealed: Meta demands it for any re-registration.
     */
    registrationPinSealed: text("registration_pin_sealed"),
    /**
     * The template the shop got approved, with its Meta language code.
     */
    templateName: text("template_name").notNull(),
    templateLanguage: text("template_language").notNull(),
    connectedAt: appNowTimestamp("connected_at").notNull(),
    /** A token refresh does not reset it. */
    numberAssignedAt: appNowTimestamp("number_assigned_at").notNull(),
    /** Set by the test send: the connection was proven, not just saved. */
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("shop_whatsapp_accounts_phone_number_unique").on(table.phoneNumberId),
    index("shop_whatsapp_accounts_waba_idx").on(table.wabaId),
  ],
);

/**
 * Each phone number's last word to DiveDay's texting number, STOP or START
 * (ADR 20261007-sms-stop-and-help). Platform-wide by carrier rule, keyed by E.164. A reply older
 * than `keyword_at` changes nothing. Nothing else removes a row: not retention, erasure or reset.
 */
export const smsOptOuts = pgTable("sms_opt_outs", {
  phone: text("phone").primaryKey(),
  optedOut: boolean("opted_out").notNull(),
  keywordAt: timestamp("keyword_at", { withTimezone: true }).notNull(),
});

/**
 * **One row per device per shop that turned on staff alerts** (ADR 20260804-manifest-web-push,
 * 20261204-staff-alerts-follow-the-person); the followed departures are derived at send time.
 * `endpoint`, `p256dh` and `auth` are a device credential: never returned or logged.
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /** Whose departures this device follows. */
    personId: uuid("person_id").notNull(),
    /** Re-subscribing updates in place. */
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    /**
     * The coalescing window lives in SQL to survive serverless invocations.
     */
    lastPushedAt: timestamp("last_pushed_at", { withTimezone: true }),
    /**
     * When the device last said it still wants alerts; retention counts from here.
     */
    confirmedAt: appNowTimestamp("confirmed_at").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("push_subscriptions_shop_endpoint_unique").on(table.shopId, table.endpoint),
    index("push_subscriptions_shop_person_idx").on(table.shopId, table.personId),
    index("push_subscriptions_confirmed_at_idx").on(table.confirmedAt),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved, { onDelete: "cascade" }),
  ],
);

export type ShopWhatsappAccount = typeof shopWhatsappAccounts.$inferSelect;

export type PushSubscription = typeof pushSubscriptions.$inferSelect;

/** Provider delivery accounting, not a recipient trail: no phone, body or raw message id. */
export const whatsAppDeliveredUsage = pgTable(
  "whatsapp_delivered_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    phoneNumberId: text("phone_number_id").notNull(),
    wabaId: text("waba_id").notNull(),
    messageFingerprint: text("message_fingerprint").notNull(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }).notNull(),
    pricingModel: text("pricing_model"),
    category: text("category"),
    pricingType: text("pricing_type"),
    billable: boolean("billable"),
    recordedAt: appNowTimestamp("recorded_at"),
  },
  (table) => [
    uniqueIndex("whatsapp_delivered_usage_message_unique").on(
      table.shopId,
      table.phoneNumberId,
      table.messageFingerprint,
    ),
    index("whatsapp_delivered_usage_window_idx").on(table.shopId, table.deliveredAt),
    index("whatsapp_delivered_usage_retention_idx").on(table.deliveredAt),
  ],
);
