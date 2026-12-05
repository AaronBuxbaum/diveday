"use server";

import { z } from "zod";
import { getDb } from "@/db/client";
import {
  confirmPushDevice,
  deletePushDevice,
  isPushDeviceUsedElsewhere,
  recordPushDevice,
} from "@/db/messages/push-subscriptions";
import { requireStaffSession } from "@/features/accounts/session";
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

export async function subscribePushAction(input: {
  endpoint: string;
  p256dh: string;
  auth: string;
}): Promise<{ ok: boolean }> {
  const staff = await requireStaffSession();
  const parsed = pushSubscriptionSchema.safeParse(input);
  if (!parsed.success) return { ok: false };
  const outcome = await recordPushDevice(await getDb(), {
    shopId: staff.user.shopId,
    personId: staff.user.personId,
    ...parsed.data,
  });
  return { ok: outcome.ok };
}

export async function unsubscribePushAction(
  endpoint: string,
): Promise<{ ok: boolean; usedElsewhere: boolean }> {
  const staff = await requireStaffSession();
  const parsed = pushEndpointSchema.safeParse(endpoint);
  if (!parsed.success) return { ok: false, usedElsewhere: false };
  const outcome = await deletePushDevice(await getDb(), staff.user.shopId, parsed.data);
  return { ok: true, usedElsewhere: outcome.usedElsewhere };
}

export async function isPushSubscribedAction(endpoint: string): Promise<boolean> {
  const staff = await requireStaffSession();
  const parsed = pushEndpointSchema.safeParse(endpoint);
  if (!parsed.success) return false;
  return confirmPushDevice(await getDb(), staff.user.shopId, parsed.data);
}

export async function isPushUsedElsewhereAction(endpoint: string): Promise<boolean> {
  const staff = await requireStaffSession();
  const parsed = pushEndpointSchema.safeParse(endpoint);
  if (!parsed.success) return false;
  return isPushDeviceUsedElsewhere(await getDb(), staff.user.shopId, parsed.data);
}
