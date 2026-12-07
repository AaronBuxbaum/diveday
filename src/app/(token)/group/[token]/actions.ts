"use server";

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
import { defineTokenAction, go, linkDoor } from "@/features/platform/token-action";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";

/**
 * The leader's page's five acts. Each re-opens the leader's link itself (the
 * group writers take the token): the token is the whole of the leader's
 * authority, and a dead one does nothing but land back on the page, which
 * says so.
 */

const page = (token: string, done?: string) => go(`/group/${token}${done ? `?done=${done}` : ""}`);

export const addDiversAction = defineTokenAction({
  door: linkDoor,
  run: async (token, _input, { form }) => {
    const text = String(form.get("divers") ?? "").slice(0, 20_000);
    const result = await addDiversAsLeader(await getDb(), token, text);
    return page(token, result ? (result.added > 0 ? "added" : "added-none") : undefined);
  },
});

export const removeDiverAction = defineTokenAction({
  door: linkDoor,
  run: async (token, _input, { form }) => {
    const diverId = z.uuid().safeParse(form.get("diverId"));
    if (diverId.success) await removeDiverAsLeader(await getDb(), token, diverId.data);
    return page(token, "removed");
  },
});

export const nudgeAction = defineTokenAction({
  door: linkDoor,
  run: async (token) => {
    const allowed = await checkRateLimit(
      rateLimitKey("group-list-nudge", token),
      RATE_LIMITS.groupListNudgeByList,
    );
    if (!allowed.allowed) return page(token, "rate-limited");
    const result = await nudgeDivers(await getDb(), token);
    if (result) after(result.send);
    return page(token, result ? "nudged" : undefined);
  },
});

export const sendToBoatAction = defineTokenAction({
  door: linkDoor,
  run: async (token, _input, { form }) => {
    const email = z
      .email()
      .max(320)
      .safeParse(String(form.get("boatEmail") ?? "").trim());
    if (!email.success) return page(token, "boat-email");
    const allowed = await checkRateLimit(
      rateLimitKey("group-list-boat", token),
      RATE_LIMITS.groupListBoatSendByList,
    );
    if (!allowed.allowed) return page(token, "rate-limited");
    const result = await sendListToBoat(await getDb(), token, email.data);
    if (result) after(result.send);
    return page(token, result ? "sent" : undefined);
  },
});

export const deleteListAction = defineTokenAction({
  door: linkDoor,
  run: async (token) => {
    const result = await deleteListAsLeader(await getDb(), token);
    return page(token, result ? "deleted" : undefined);
  },
});
