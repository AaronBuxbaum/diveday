"use server";

import { z } from "zod";
import { defineAnswer } from "@/features/platform/server-action";
import { type ConservationResult, recordTripConservation } from "@/features/sites/conservation";
import { tripBound, tripPage } from "./trip-config";

export type ConservationActionResult = ConservationResult & {
  targetId?: string;
  undo?: { id: string; revision: number };
};

/** The fields are read raw: a refused value answers `invalid` on the row it was about. */
export const recordConservationAction = defineAnswer({
  gate: "staff",
  bound: tripBound,
  takes: "state",
  run: async (ctx, _input, tripId): Promise<ConservationActionResult> => {
    const { form } = ctx;
    const id = form.get("id");
    const operation = form.get("operation") ?? "record";
    const revision = form.get("revision");
    if (
      !z.uuid().safeParse(tripId).success ||
      (id && !z.uuid().safeParse(id).success) ||
      (operation !== "record" && operation !== "delete" && operation !== "restore") ||
      (id && !z.coerce.number().int().positive().safeParse(revision).success)
    )
      return { ok: false, reason: "invalid", targetId: typeof id === "string" ? id : undefined };
    const result = await recordTripConservation(ctx.db, {
      shopId: ctx.shopId,
      personId: ctx.personId,
      tripId,
      operation,
      id: typeof id === "string" ? id : undefined,
      revision: id ? Number(revision) : undefined,
      fact: Object.fromEntries(
        ["kind", "quantity", "location", "note"].map((key) => [key, form.get(key)]),
      ),
    });
    if (result.ok) {
      ctx.revalidate(tripPage(ctx, tripId));
      ctx.revalidate("/ready/[token]", "page");
      ctx.revalidate("/recap/[token]", "page");
    }
    return {
      ...result,
      targetId: typeof id === "string" ? id : undefined,
      ...(result.ok && operation === "delete" && typeof id === "string"
        ? { undo: { id, revision: Number(revision) + 1 } }
        : {}),
    };
  },
});
