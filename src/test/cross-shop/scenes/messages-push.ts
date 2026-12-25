import { vi } from "vitest";
import type { AppDb } from "@/db/client";
import {
  claimDuePushTargets,
  confirmPushDevice,
  deletePushDevice,
  deletePushSubscriptionsById,
  isPushDeviceUsedElsewhere,
  pushManifestChanged,
  pushTripAlert,
  recordPushDevice,
} from "@/db/messages/push-subscriptions";
import { pushSubscriptions } from "@/db/schema";
import { insertTrip } from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";

const ENDPOINT = "https://push.invalid/swept";

const device = (shopId: string, personId: string) => ({
  shopId,
  personId,
  endpoint: ENDPOINT,
  p256dh: "swept-p256dh",
  auth: "swept-auth",
});

async function subscribed(db: AppDb, a: ShopA) {
  const trip = await insertTrip(db, a.shopId, { title: "Push reef", startsAt: a.now });
  const [row] = await db
    .insert(pushSubscriptions)
    .values({ ...device(a.shopId, a.staffId), confirmedAt: a.now })
    .returning({ id: pushSubscriptions.id });
  if (!row) throw new Error("no push device was written");
  return { tripId: trip.id, subscriptionId: row.id };
}

const words = () => ({ title: "Boat news", body: "The manifest changed." });

export const MESSAGES_PUSH_SCENES: readonly Scene[] = [
  scene(subscribed, ({ shopId, staffId, now }, push, a) => [
    call(claimDuePushTargets, shopId, push.tripId, now),
    call(recordPushDevice, device(shopId, staffId)),
    call(recordPushDevice, device(shopId, a.staffId)),
    call(confirmPushDevice, shopId, ENDPOINT),
    call(isPushDeviceUsedElsewhere, shopId, ENDPOINT),
    call(deletePushDevice, shopId, ENDPOINT),
    call(deletePushSubscriptionsById, shopId, [push.subscriptionId]),
  ]),
  scene(
    (db, a) => {
      vi.stubEnv("DIVEDAY_DISABLE_EXTERNAL_HTTP", "");
      vi.stubEnv("VAPID_PUBLIC_KEY", "swept-public");
      vi.stubEnv("VAPID_PRIVATE_KEY", "swept-private");
      vi.stubEnv("VAPID_SUBJECT", "mailto:push@example.com");
      return subscribed(db, a);
    },
    ({ shopId, now }, push) => [
      call(pushTripAlert, shopId, push.tripId, { url: "/shop", words }),
      call(pushManifestChanged, shopId, push.tripId, now),
    ],
  ),
];
