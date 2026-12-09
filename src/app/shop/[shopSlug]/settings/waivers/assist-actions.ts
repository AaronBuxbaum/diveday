"use server";

import { z } from "zod";
import { canPersonManageWaiverTemplates } from "@/db/accounts/authz";
import { type WaiverPdfDraft, waiverDraftFromPdf } from "@/features/ai/file-assists";
import { formValue } from "@/features/platform/form-parse";
import { defineAnswer } from "@/features/platform/server-action";
import { WAIVER_PDF_MAX_BYTES } from "@/features/waivers/waiver-draft";

/**
 * **The release, drafted from the shop's current PDF** (ADR
 * 20261018-claude-assists; the `waiver-import` assist). Answers text for the
 * release editor and the paragraphs it left out, and writes nothing: the owner reads it there and publishes
 * through `saveWaiverAction`, with its materiality choice, or does not. The
 * file is checked here for size and for a PDF's own header before anything is
 * sent. Gated like the editor itself.
 */
export const draftWaiverFromPdfAction = defineAnswer({
  gate: "staff",
  input: z.object({ pdf: formValue() }),
  run: async ({ db, shopId, personId }, { pdf }): Promise<WaiverPdfDraft> => {
    if (!(await canPersonManageWaiverTemplates(db, shopId, personId))) {
      return { status: "failed" };
    }
    if (!(pdf instanceof File) || pdf.size === 0 || pdf.size > WAIVER_PDF_MAX_BYTES) {
      return { status: "failed" };
    }
    const bytes = new Uint8Array(await pdf.arrayBuffer());
    return waiverDraftFromPdf(db, { shopId, bytes });
  },
});
