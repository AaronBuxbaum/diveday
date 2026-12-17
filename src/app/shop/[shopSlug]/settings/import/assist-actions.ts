"use server";

import { z } from "zod";
import { canPerson } from "@/db/accounts/authz";
import { importAssistFor } from "@/features/ai/file-assists";
import { defineAnswer } from "@/features/platform/server-action";
import { type ImportAssist, MAX_IMPORT_BYTES } from "@/lib/records/import";

/**
 * **Map the columns the importer could not** (ADR 20261018-claude-assists; the `import` assist).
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
    if (!(await canPerson(db, shopId, personId, "importShopData"))) return null;
    return importAssistFor(db, { shopId, csv });
  },
});
