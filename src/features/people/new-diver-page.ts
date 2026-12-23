import type { AppDb } from "@/db/client";
import { findSimilarDiversFor } from "@/features/people/divers";
import { readFormDraft } from "@/features/platform/form-drafts";

/**
 * **The new-diver form's reads**: what this person had typed
 * here when they were last interrupted (ADR 20260906-before-you-ask, decision
 * 3); the divers a name being confirmed reads like; and, for a walk-in party
 * the on-file check stopped, who each stopped row reads like (rows with no
 * match dropped).
 */
export async function getNewDiverPage(
  db: AppDb,
  shopId: string,
  personId: string,
  input: {
    confirmName?: string;
    onFile: readonly { row: number; typedName: string }[];
  },
) {
  const confirming = input.confirmName ? [input.confirmName] : [];
  const [draft, matches] = await Promise.all([
    readFormDraft(db, shopId, personId, "new_diver"),
    findSimilarDiversFor(db, shopId, [
      ...confirming,
      ...input.onFile.map((entry) => entry.typedName),
    ]),
  ]);
  const onFile = input.onFile.map((entry, index) => ({
    ...entry,
    matches: matches[confirming.length + index] ?? [],
  }));
  const potentialMatches = confirming.length > 0 ? (matches[0] ?? []) : [];
  return {
    draft,
    potentialMatches,
    onFileRows: onFile.filter((entry) => entry.matches.length > 0),
  };
}
