"use server";

import { z } from "zod";
import { canPersonManageSafetyChecklist } from "@/db/accounts/authz";
import {
  createChecklistItem,
  deleteChecklistItem,
  listChecklistItems,
  reorderChecklistItems,
} from "@/db/boarding/pre-departure-check";
import {
  type ActionContext,
  type ActionGates,
  defineAction,
  land,
  reasonNotice,
} from "@/features/platform/server-action";

const gate: ActionGates = [
  {
    allow: canPersonManageSafetyChecklist,
    refusal: { landing: ["settings"], notice: "not-authorized" },
  },
];

const back = (ctx: ActionContext) => ctx.path("safety-checklist");
const invalid = (ctx: ActionContext) => land(back(ctx), "checklist-item-invalid");

export const addChecklistItemAction = defineAction({
  gate,
  input: z.object({ label: z.string().trim().min(1).max(200) }),
  invalid,
  run: async (ctx, { label }) => {
    const outcome = await createChecklistItem(ctx.db, {
      shopId: ctx.shopId,
      personId: ctx.personId,
      label,
    });
    if (!outcome.ok) return land(back(ctx), reasonNotice(`checklist-item-${outcome.reason}`));
    return land(back(ctx), "checklist-item-added");
  },
});

const itemSchema = z.object({ itemId: z.uuid() });

export const deleteChecklistItemAction = defineAction({
  gate,
  input: itemSchema,
  invalid,
  run: async (ctx, { itemId }) => {
    const outcome = await deleteChecklistItem(ctx.db, {
      shopId: ctx.shopId,
      personId: ctx.personId,
      itemId,
    });
    if (!outcome.ok) return land(back(ctx), "checklist-item-not-authorized");
    return land(back(ctx), "checklist-item-deleted");
  },
});

/**
 * Swap one item with its neighbor and write the whole order back —
 * `reorderChecklistItems` takes the list whole, and a short shop list makes
 * that cheaper than a dedicated single-row move.
 */
export const moveChecklistItemAction = defineAction({
  gate,
  input: itemSchema.extend({ direction: z.enum(["up", "down"]) }),
  invalid,
  run: async (ctx, { itemId, direction }) => {
    const items = await listChecklistItems(ctx.db, ctx.shopId);
    const index = items.findIndex((item) => item.id === itemId);
    const swapWith = direction === "up" ? index - 1 : index + 1;
    if (index === -1 || swapWith < 0 || swapWith >= items.length) {
      return land(back(ctx), "checklist-item-move-refused");
    }
    const orderedIds = items.map((item) => item.id);
    [orderedIds[index], orderedIds[swapWith]] = [orderedIds[swapWith], orderedIds[index]];
    await reorderChecklistItems(ctx.db, {
      shopId: ctx.shopId,
      personId: ctx.personId,
      orderedIds,
    });
    return land(back(ctx));
  },
});
