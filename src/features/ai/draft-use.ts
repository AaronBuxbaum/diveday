import { and, count, eq, gte, like, lt, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { asText } from "@/db/platform/sql-values";
import { assistResults } from "@/db/schema/index";
import { recordAssistResult } from "./assist-results";

/**
 * **Whether a drafted reply was any use**: what staff sent, set against what
 * Claude drafted into the box. `used` is the draft as it was; `edited` keeps
 * most of the draft's words; `discarded` is a reply that kept little of it.
 * Only the code is kept, one `assist_results` row per sent reply, never either
 * text, so the founder's digest can say how often a draft goes out.
 */
export type DraftUse = "used" | "edited" | "discarded";

/** At least this share of the draft's words still in the reply reads as an edit. */
const EDITED_FLOOR = 0.6;

const FEATURE = "inbox_draft";
const SUBJECT_PREFIX = "reply:";

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export function draftUse(draft: string, sent: string): DraftUse {
  const drafted = words(draft);
  const said = words(sent);
  if (drafted.join(" ") === said.join(" ")) return "used";
  if (drafted.length === 0) return "discarded";
  const left = new Map<string, number>();
  for (const word of said) left.set(word, (left.get(word) ?? 0) + 1);
  let kept = 0;
  for (const word of drafted) {
    const remaining = left.get(word) ?? 0;
    if (remaining > 0) {
      kept += 1;
      left.set(word, remaining - 1);
    }
  }
  return kept / drafted.length >= EDITED_FLOOR ? "edited" : "discarded";
}

/** Records how a sent reply used the draft it started from; nothing when there was none. */
export async function recordDraftUse(
  db: AppDb,
  input: { shopId: string; replyId: string; draft: string | null | undefined; sent: string },
): Promise<DraftUse | null> {
  if (!input.draft?.trim()) return null;
  const use = draftUse(input.draft, input.sent);
  await recordAssistResult(db, {
    shopId: input.shopId,
    feature: FEATURE,
    subjectKey: `${SUBJECT_PREFIX}${input.replyId}`,
    value: { use },
    inputDigest: "",
  });
  return use;
}

export type DraftUseCounts = Record<DraftUse, number>;

/** Every shop's sent drafted replies in `[startsAt, endsAt)`, by how the draft was used. */
export async function countDraftUses(
  db: AppDb,
  range: { startsAt: Date; endsAt: Date },
): Promise<DraftUseCounts> {
  const rows = await db
    .select({ use: sql`${assistResults.value}->>'use'`.mapWith(asText).nullable(), count: count() })
    .from(assistResults)
    .where(
      and(
        eq(assistResults.feature, FEATURE),
        like(assistResults.subjectKey, `${SUBJECT_PREFIX}%`),
        gte(assistResults.createdAt, range.startsAt),
        lt(assistResults.createdAt, range.endsAt),
      ),
    )
    .groupBy(sql`${assistResults.value}->>'use'`);
  const counts: DraftUseCounts = { used: 0, edited: 0, discarded: 0 };
  for (const row of rows) {
    if (row.use === "used" || row.use === "edited" || row.use === "discarded") {
      counts[row.use] = row.count;
    }
  }
  return counts;
}
