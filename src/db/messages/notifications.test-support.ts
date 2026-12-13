import type { Notification, NotificationProvider } from "@/lib/messages/notifications";

export const TOKEN = "b3f1c0de-secret-bearer-token-nobody-may-read";

export function linkBearing(shopId: string, kind: string): Notification {
  const account = {
    userAccountId: "00000000-0000-4000-8000-00000000a001",
    ownerName: "Ola",
    tokenId: "00000000-0000-4000-8000-00000000a002",
    shopId,
    to: "front-desk@example.invalid",
    locale: "en-US" as const,
    expiresAt: new Date("2026-09-05T12:00:00.000Z"),
    timezone: "America/New_York",
  };
  const url = `https://diveday.test/verify/${TOKEN}`;
  switch (kind) {
    case "email_verification":
      return { ...account, kind: "address_confirmation", purpose: "account", confirmUrl: url };
    case "password_reset_request":
      return { ...account, kind: "password_reset_request", resetUrl: url };
    default:
      return {
        ...account,
        kind: "staff_invite",
        inviteeName: "Ola Roe",
        shopName: "Blue Mantis",
        inviterName: "Ida Vance",
        roleLabels: ["Divemaster"],
        inviteUrl: url,
      };
  }
}

export const failsRetryably: NotificationProvider = {
  async send() {
    return { status: "failed", retryable: true, errorCode: "temporary_failure" };
  },
};
