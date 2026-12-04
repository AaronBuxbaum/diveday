import { type AssistOptions, runAssist, runAssistOutcome } from "@/features/ai/assists";
import {
  type LeftOutParagraph,
  looksLikePdf,
  WAIVER_PDF_MAX_BYTES,
  waiverDraftBody,
  waiverDraftCall,
} from "@/features/waivers/waiver-draft";
import type { AppDb } from "../../db/client";
import {
  importAssistFrom,
  importAssistSample,
  importMappingCall,
} from "../../lib/assists/import-mapping";
import type { ImportAssist } from "../../lib/import";

/**
 * **The two assists that read a file the owner brought** (ADR
 * 20261018-claude-assists; the `import` and `waiver-import` assists). Nothing
 * here writes: an import mapping goes back to the wizard's preview, where the
 * owner confirms it and the importer re-reads it, and a waiver draft fills the
 * release editor, where the owner publishes it or not.
 */

/**
 * A mapping for the columns and level spellings the importer could not read
 * itself, from the headers and a masked sample of at most fifty rows. Null when
 * there was nothing to ask, or the assist is dark or failed.
 */
export async function importAssistFor(
  db: AppDb,
  input: { shopId: string; csv: string } & AssistOptions,
): Promise<ImportAssist | null> {
  const sample = importAssistSample(input.csv);
  if (!sample) return null;
  const value = await runAssist(db, {
    ...input,
    feature: "import_mapping",
    call: importMappingCall(sample),
  });
  return value ? importAssistFrom(value, sample) : null;
}

/**
 * A release drafted from the PDF the owner chose: its text and what it left
 * out; `too_long` when the answer ran past what one call may write, which is
 * said as such rather than filling the editor with a part; `failed` for
 * anything else (not a PDF, not a waiver, unreadable, dark).
 */
export type WaiverPdfDraft =
  | { status: "drafted"; body: string; leftOut: LeftOutParagraph[] }
  | { status: "too_long" }
  | { status: "failed" };

export async function waiverDraftFromPdf(
  db: AppDb,
  input: { shopId: string; bytes: Uint8Array } & AssistOptions,
): Promise<WaiverPdfDraft> {
  if (input.bytes.length > WAIVER_PDF_MAX_BYTES || !looksLikePdf(input.bytes)) {
    return { status: "failed" };
  }
  const { value, outcome } = await runAssistOutcome(db, {
    ...input,
    feature: "waiver_import",
    call: waiverDraftCall(Buffer.from(input.bytes).toString("base64")),
  });
  if (outcome === "truncated") return { status: "too_long" };
  const draft = value ? waiverDraftBody(value) : null;
  return draft ? { status: "drafted", ...draft } : { status: "failed" };
}
