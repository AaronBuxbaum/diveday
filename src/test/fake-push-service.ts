import { afterEach, beforeEach, vi } from "vitest";
import type { AppDb } from "@/db/client";

/** What the browser push service was asked to deliver, one entry per device. */
const sent: { endpoint: string; payload: string }[] = [];

/**
 * The browser push service, in memory, as the `web-push` module. Everything on our side of it is
 * real: who follows a departure, the words, the payload. A test file loads it with
 * `vi.mock("web-push", async () => (await import("@/test/fake-push-service")).webPushModule)`.
 */
export const webPushModule = {
  async sendNotification(subscription: { endpoint: string }, payload: string) {
    sent.push({ endpoint: subscription.endpoint, payload });
    return { statusCode: 201, body: "", headers: {} };
  },
};

/** Turns push on for the file and empties `sent` before each test. */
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

/** One phone with staff alerts on, for this person in this shop. */
export async function turnOnAlerts(db: AppDb, shopId: string, personId: string): Promise<void> {
  // Loaded here, not above: it imports `web-push`, which this file stands in for.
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
