"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { requireStaffSession } from "@/features/accounts/session";
import { parseForm } from "@/features/platform/form-parse";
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
export async function importContactsAction(
  _prev: ImportActionState,
  formData: FormData,
): Promise<ImportActionState> {
  const session = await requireStaffSession();
  const db = await getDb();
  if (!(await canPersonImportShopData(db, session.user.shopId, session.user.personId))) {
    return { status: "error", code: "not_owner_or_manager" };
  }

  const parsed = parseForm(contactsForm, formData);
  if (!parsed.ok) return { status: "error", code: "invalid_mapping" };
  const manual = parsed.data.manual ? parseManualImportMapping(parsed.data.manual) : undefined;
  if (manual === null) return { status: "error", code: "invalid_mapping" };
  const csv = parsed.ok ? parsed.data.csv : "";
  if (!csv.trim()) return { status: "error", code: "csv_required" };

  // The shop's today, re-read here rather than taken from the browser: a
  // booking after it is a seat sold elsewhere, never a visit.
  const shop = await getShopById(db, session.user.shopId);
  const today = calendarDateInTimezone(nowDate(), shop?.timezone ?? "UTC");
  const prepared = prepareContactImport(csv, {
    today,
    manual,
    assist: parseImportAssist(parsed.ok ? parsed.data.assist : null),
  });
  if (prepared.fatal) {
    return { status: "error", code: prepared.fatal.code, params: prepared.fatal.params };
  }
  if (prepared.totals.importable === 0) {
    return { status: "error", code: "no_importable_rows" };
  }

  const summary = await commitContactImport(
    db,
    session.user.shopId,
    prepared,
    session.user.personId,
    declinedSizeNote,
  );
  // The roster and its counts change; refresh the divers surface.
  revalidatePath(`/shop/${session.user.shopSlug}/divers`);
  return { status: "done", summary, requestId: parsed.data.requestId };
}

/** No customer data leaves this shop; preview returns only outcomes for the submitted rows. */
export async function previewContactImportAction(formData: FormData) {
  const session = await requireStaffSession();
  const db = await getDb();
  if (!(await canPersonImportShopData(db, session.user.shopId, session.user.personId))) {
    return { status: "error" as const };
  }
  const parsed = parseForm(contactsForm, formData);
  if (!parsed.ok) return { status: "error" as const };
  const manual = parsed.data.manual ? parseManualImportMapping(parsed.data.manual) : undefined;
  if (manual === null) return { status: "error" as const };
  const shop = await getShopById(db, session.user.shopId);
  const prepared = prepareContactImport(parsed.data.csv, {
    today: calendarDateInTimezone(nowDate(), shop?.timezone ?? "UTC"),
    manual,
    assist: parseImportAssist(parsed.data.assist),
  });
  if (prepared.fatal) return { status: "error" as const };
  return {
    status: "ready" as const,
    rows: await previewContactImportMatches(db, session.user.shopId, prepared),
  };
}
