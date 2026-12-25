import type { Notification } from "./kinds";

/**
 * The provider seam: what "send this" means, what came back, and the two
 * behaviours every provider owes regardless of vendor — refusing a reserved
 * test recipient, and degrading to "not configured" rather than throwing when
 * no credentials are set.
 */

type WithheldReason = "demo_shop" | "rehearsal";

/** A send DiveDay chose not to make: nothing left, nothing is retried, and no other channel stands in. */
export type WithheldDelivery = { status: "withheld"; reason: WithheldReason };

export const WITHHELD_ERROR_CODES = {
  demo_shop: "demo_shop_held",
  rehearsal: "rehearsal_departure",
} as const satisfies Record<WithheldReason, string>;

export type NotificationDelivery =
  | { status: "sent"; providerMessageId: string }
  | { status: "not_configured" }
  | WithheldDelivery
  | {
      status: "failed";
      retryable?: boolean;
      /** Whether this failed notification was durably queued for retry. */
      retryQueued?: boolean;
      retryAfterMs?: number;
      httpStatus?: number;
      errorCode?: string;
      detail?: string;
    };

export interface NotificationProvider {
  send(
    notification: Notification,
    options?: { signal?: AbortSignal },
  ): Promise<NotificationDelivery>;
  sendBatch?(
    notifications: Notification[],
    options?: { signal?: AbortSignal },
  ): Promise<NotificationDelivery[]>;
}

/** Upper bound for one provider dispatch, including its own retry ladder. */
export const NOTIFICATION_PROVIDER_TIMEOUT_MS = 4_000;

export function notificationProviderSignal(): AbortSignal {
  return AbortSignal.timeout(NOTIFICATION_PROVIDER_TIMEOUT_MS);
}

const reservedTestEmailDomains = [
  "example.com",
  "example.org",
  "example.net",
  "test.com",
  "example",
  "invalid",
  "localhost",
  "test",
  // Demo credentials and seeded people are intentionally non-deliverable.
  // Keep this guard at the provider boundary so every mail path (including
  // deferred account invites and batch sends) gets the same protection.
  "demo.com",
];

export function reservedTestRecipientDelivery(to: string): NotificationDelivery | null {
  const domain = to
    .slice(to.lastIndexOf("@") + 1)
    .toLowerCase()
    .replace(/\.$/, "");
  const isReserved = reservedTestEmailDomains.some(
    (reservedDomain) => domain === reservedDomain || domain.endsWith(`.${reservedDomain}`),
  );
  if (!isReserved) return null;
  return {
    status: "failed",
    retryable: false,
    errorCode: "invalid_test_recipient",
    detail:
      "Reserved test domains such as example.com are blocked. Use a real recipient or an SES mailbox simulator address such as success@simulator.amazonses.com.",
  };
}

export const DEMO_SHOP_HELD_DELIVERY: WithheldDelivery = {
  status: "withheld",
  reason: "demo_shop",
};

export type StoredDelivery = Exclude<NotificationDelivery, WithheldDelivery>;

/** A withheld send as a row or a log line spells it: `failed`, with the code that says it was on purpose. */
export function deliveryAsStored(delivery: NotificationDelivery): StoredDelivery {
  if (delivery.status !== "withheld") return delivery;
  return {
    status: "failed",
    retryable: false,
    errorCode: WITHHELD_ERROR_CODES[delivery.reason],
  };
}

export const disabledNotificationProvider: NotificationProvider = {
  async send() {
    return { status: "not_configured" };
  },
};
