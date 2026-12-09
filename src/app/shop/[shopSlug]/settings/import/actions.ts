"use server";

import { z } from "zod";
import { defineAnswer } from "@/features/platform/server-action";
import {
  canPersonImportShopData,
  commitContactImport,
  type ImportSummary,
  previewContactImportMatches,
} from "@/features/records/import";
import { declinedSizeNote } from "@/i18n/import-notes";
import { parseImportAssist } from "@/lib/ai/assists/import-mapping";
import type { ImportFatalCode, ImportFatalParams } from "@/lib/records/import";
import { prepareContactImport } from "@/lib/records/import";
import { parseManualImportMapping } from "@/lib/records/import-manual-mapping";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

/** The pasted or uploaded CSV, as text the client read off the file. */
const contactsForm = z.object({
  csv: z.string().default(""),
  // Claude's mapping as the preview showed it (the `import` assist): re-read
  // through its own schema below and never trusted further than the importer
  // trusts any header.
  assist: z.string().max(20_000).optional(),
  manual: z.string().max(20_000).optional(),
  requestId: z.string().max(100).optional(),
});

export type ImportActionErrorCode =
  | ImportFatalCode
  | "not_owner_or_manager"
  | "csv_required"
  | "no_importable_rows"
  | "invalid_mapping";

export type ImportActionState =
  | { status: "idle" }
  | { status: "error"; code: ImportActionErrorCode; params?: ImportFatalParams }
  | { status: "done"; summary: ImportSummary; requestId?: string };

/**
 * Commits a pasted/uploaded contacts CSV. The client previews with the same
 * pure preparation, but this is the authority: it re-checks owner/manager
 * against the database, re-prepares the raw text server-side (so the safety
 * normalization is never client-trusted), and only then writes. The shop comes
 * from the session, never the URL.
 */
export const importContactsAction = defineAnswer({
  gate: "staff",
  takes: "state",
  input: contactsForm,
  invalid: (): ImportActionState => ({ status: "error", code: "invalid_mapping" }),
  run: async (ctx, form): Promise<ImportActionState> => {
    const { db, shopId, personId } = ctx;
    if (!(await canPersonImportShopData(db, shopId, personId))) {
      return { status: "error", code: "not_owner_or_manager" };
    }
    const manual = form.manual ? parseManualImportMapping(form.manual) : undefined;
    if (manual === null) return { status: "error", code: "invalid_mapping" };
    if (!form.csv.trim()) return { status: "error", code: "csv_required" };

    // The shop's today, re-read here rather than taken from the browser: a
    // booking after it is a seat sold elsewhere, never a visit.
    const shop = await ctx.shop();
    const today = calendarDateInTimezone(nowDate(), shop.timezone);
    const prepared = prepareContactImport(form.csv, {
      today,
      manual,
      assist: parseImportAssist(form.assist),
    });
    if (prepared.fatal) {
      return { status: "error", code: prepared.fatal.code, params: prepared.fatal.params };
    }
    if (prepared.totals.importable === 0) {
      return { status: "error", code: "no_importable_rows" };
    }

    const summary = await commitContactImport(db, shopId, prepared, personId, declinedSizeNote);
    // The roster and its counts change; refresh the divers surface.
    ctx.revalidate(ctx.path("divers"));
    return { status: "done", summary, requestId: form.requestId };
  },
});

/** No customer data leaves this shop; preview returns only outcomes for the submitted rows. */
type ImportPreview =
  | { status: "error" }
  | { status: "ready"; rows: Awaited<ReturnType<typeof previewContactImportMatches>> };

export const previewContactImportAction = defineAnswer({
  gate: "staff",
  input: contactsForm,
  invalid: (): ImportPreview => ({ status: "error" }),
  run: async (ctx, form): Promise<ImportPreview> => {
    const { db, shopId, personId } = ctx;
    if (!(await canPersonImportShopData(db, shopId, personId))) return { status: "error" };
    const manual = form.manual ? parseManualImportMapping(form.manual) : undefined;
    if (manual === null) return { status: "error" };
    const shop = await ctx.shop();
    const prepared = prepareContactImport(form.csv, {
      today: calendarDateInTimezone(nowDate(), shop.timezone),
      manual,
      assist: parseImportAssist(form.assist),
    });
    if (prepared.fatal) return { status: "error" };
    return { status: "ready", rows: await previewContactImportMatches(db, shopId, prepared) };
  },
});
