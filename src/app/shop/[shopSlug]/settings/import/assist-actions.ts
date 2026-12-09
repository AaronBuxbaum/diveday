"use server";

import { z } from "zod";
import { importAssistFor } from "@/features/ai/file-assists";
import { defineAnswer } from "@/features/platform/server-action";
import { canPersonImportShopData } from "@/features/records/import";
import { type ImportAssist, MAX_IMPORT_BYTES } from "@/lib/records/import";

/**
 * **Map the columns the importer could not** (ADR 20261018-claude-assists; the
 * `import` assist). The wizard posts the file's text; the sample Claude sees is
 * built here, on the server, from the headers and at most fifty rows, masked,
 * with any column that mentions health left out (`importAssistSample`). The
 * answer goes back to the preview, where the owner reads every mapped column
 * before confirming, and the confirm re-reads it through its schema. Gated to
 * owner and manager, like the import itself.
 */
export const mapImportColumnsAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([
    z
      .string()
      .max(MAX_IMPORT_BYTES)
      .refine((csv) => csv.trim() !== ""),
  ]),
  invalid: () => null,
  run: async ({ db, shopId, personId }, [csv]): Promise<ImportAssist | null> => {
    if (!(await canPersonImportShopData(db, shopId, personId))) return null;
    return importAssistFor(db, { shopId, csv });
  },
});
