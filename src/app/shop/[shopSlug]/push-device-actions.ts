"use server";

import { z } from "zod";
import {
  confirmPushDevice,
  deletePushDevice,
  isPushDeviceUsedElsewhere,
  recordPushDevice,
} from "@/db/messages/push-subscriptions";
import { defineAnswer } from "@/features/platform/server-action";
import { isAllowedPushEndpoint } from "@/lib/messages/notifications";

/**
 * Alerts on this phone (ADR 20261204-staff-alerts-follow-the-person). Each
 * action takes the shop and person from the session, never from the client.
 * The endpoint is a URL this server later POSTs to, so it is checked against
 * the known push services (`isAllowedPushEndpoint`), not merely parsed.
 */
const pushEndpointSchema = z.string().refine(isAllowedPushEndpoint);
const pushSubscriptionSchema = z.object({
  endpoint: pushEndpointSchema,
  p256dh: z.string().min(1).max(256),
  auth: z.string().min(1).max(256),
});

export const subscribePushAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([pushSubscriptionSchema]),
  invalid: () => ({ ok: false }),
  run: async ({ db, shopId, personId }, [device]): Promise<{ ok: boolean }> => {
    const outcome = await recordPushDevice(db, { shopId, personId, ...device });
    return { ok: outcome.ok };
  },
});

export const unsubscribePushAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([pushEndpointSchema]),
  invalid: () => ({ ok: false, usedElsewhere: false }),
  run: async ({ db, shopId }, [endpoint]): Promise<{ ok: boolean; usedElsewhere: boolean }> => {
    const outcome = await deletePushDevice(db, shopId, endpoint);
    return { ok: true, usedElsewhere: outcome.usedElsewhere };
  },
});

export const isPushSubscribedAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([pushEndpointSchema]),
  invalid: () => false,
  run: async ({ db, shopId }, [endpoint]): Promise<boolean> =>
    confirmPushDevice(db, shopId, endpoint),
});

export const isPushUsedElsewhereAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([pushEndpointSchema]),
  invalid: () => false,
  run: async ({ db, shopId }, [endpoint]): Promise<boolean> =>
    isPushDeviceUsedElsewhere(db, shopId, endpoint),
});
