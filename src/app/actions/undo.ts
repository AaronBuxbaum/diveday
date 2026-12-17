"use server";

import { notFound } from "next/navigation";
import { formFields } from "@/features/platform/form-parse";
import { defineAction } from "@/features/platform/server-action";
import { readUndoOffer } from "@/features/platform/undo";
import { takeBack } from "./undo-registry";

/**
 * **The one Undo**: every land-then-undo toast posts here, with the offer its removal landed with
 * (`src/features/platform/undo.ts`) as hidden fields.
 */
export const undoAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const offer = readUndoOffer(formFields(ctx.form));
    if (!offer) notFound();
    return takeBack(ctx, offer);
  },
});
