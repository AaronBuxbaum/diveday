"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import {
  addDiversAsLeader,
  deleteListAsLeader,
  nudgeDivers,
  removeDiverAsLeader,
  sendListToBoat,
} from "@/features/groups/group-list";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";

/**
 * The leader's page's five acts. Each re-opens the leader's link itself: the
 * token is the whole of the leader's authority, and a dead one does nothing
 * but land back on the page, which says so.
 */

const page = (token: string, done?: string) => `/group/${token}${done ? `?done=${done}` : ""}`;

export async function addDiversAction(token: string, formData: FormData) {
  const text = String(formData.get("divers") ?? "").slice(0, 20_000);
  const result = await addDiversAsLeader(await getDb(), token, text);
  redirect(page(token, result ? (result.added > 0 ? "added" : "added-none") : undefined));
}

export async function removeDiverAction(token: string, formData: FormData) {
  const diverId = z.uuid().safeParse(formData.get("diverId"));
  if (diverId.success) await removeDiverAsLeader(await getDb(), token, diverId.data);
  redirect(page(token, "removed"));
}

export async function nudgeAction(token: string) {
  const allowed = await checkRateLimit(
    rateLimitKey("group-list-nudge", token),
    RATE_LIMITS.groupListNudgeByList,
  );
  if (!allowed.allowed) redirect(page(token, "rate-limited"));
  const result = await nudgeDivers(await getDb(), token);
  if (result) after(result.send);
  redirect(page(token, result ? "nudged" : undefined));
}

export async function sendToBoatAction(token: string, formData: FormData) {
  const email = z
    .email()
    .max(320)
    .safeParse(String(formData.get("boatEmail") ?? "").trim());
  if (!email.success) redirect(page(token, "boat-email"));
  const allowed = await checkRateLimit(
    rateLimitKey("group-list-boat", token),
    RATE_LIMITS.groupListBoatSendByList,
  );
  if (!allowed.allowed) redirect(page(token, "rate-limited"));
  const result = await sendListToBoat(await getDb(), token, email.data);
  if (result) after(result.send);
  redirect(page(token, result ? "sent" : undefined));
}

export async function deleteListAction(token: string) {
  const result = await deleteListAsLeader(await getDb(), token);
  redirect(page(token, result ? "deleted" : undefined));
}
