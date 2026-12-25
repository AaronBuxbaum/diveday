import { afterEach, beforeEach, vi } from "vitest";
import type { AppDb } from "@/db/client";

const sent: { endpoint: string; payload: string }[] = [];

export const webPushModule = {
  async sendNotification(subscription: { endpoint: string }, payload: string) {
    sent.push({ endpoint: subscription.endpoint, payload });
    return { statusCode: 201, body: "", headers: {} };
  },
};

export function fakePushService() {
  beforeEach(() => {
    sent.length = 0;
    vi.stubEnv("VAPID_PUBLIC_KEY", "pub");
    vi.stubEnv("VAPID_PRIVATE_KEY", "priv");
    vi.stubEnv("VAPID_SUBJECT", "mailto:ops@dive.day");
  });
  afterEach(() => vi.unstubAllEnvs());
  return { sent };
}

export async function turnOnAlerts(db: AppDb, shopId: string, personId: string): Promise<void> {
  const { recordPushDevice } = await import("@/db/messages/push-subscriptions");
  const recorded = await recordPushDevice(db, {
    shopId,
    personId,
    endpoint: `https://fcm.googleapis.com/fcm/send/${personId}`,
    p256dh: "p",
    auth: "a",
  });
  if (!recorded.ok) throw new Error("the shop is at its device limit");
}
