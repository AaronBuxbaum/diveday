"use server";

import { z } from "zod";
import { importAssistFor } from "@/features/ai/file-assists";
import { defineAnswer } from "@/features/platform/server-action";
import { type ImportAssist, MAX_IMPORT_BYTES } from "@/lib/records/import";
import { importGate } from "../action-gates";

/**
 * **Map the columns the importer could not** (ADR 20261018-claude-assists; the `import` assist).
 */
export const mapImportColumnsAction = defineAnswer({
  gate: "staff",
  weighs: importGate,
  takes: "args",
  input: z.tuple([
    z
      .string()
      .max(MAX_IMPORT_BYTES)
      .refine((csv) => csv.trim() !== ""),
  ]),
  invalid: () => null,
  run: async ({ db, shopId, allowed }, [csv]): Promise<ImportAssist | null> => {
    if (!(await allowed())) return null;
    return importAssistFor(db, { shopId, csv });
  },
});
