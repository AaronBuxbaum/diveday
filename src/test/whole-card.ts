import type { cards } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";

type CardRow = typeof cards.$inferInsert;

export function wholeCard<T extends CardRow>(row: T): T {
  const evidenced = Boolean(row.importedAt || row.issuedByShopAt);
  const reviewedAt =
    "reviewedAt" in row
      ? (row.reviewedAt ?? null)
      : row.reviewedByPersonId || (row.status === "verified" && !evidenced)
        ? nowDate()
        : null;
  return {
    ...row,
    reviewedAt,
    reviewedByPersonId: reviewedAt ? (row.reviewedByPersonId ?? row.personId) : null,
    issuedByPersonId: row.issuedByShopAt ? (row.issuedByPersonId ?? row.personId) : null,
    deletionKind: row.deletedAt ? (row.deletionKind ?? "system") : null,
  };
}

export function wholeCards<T extends CardRow>(rows: T[]): T[] {
  return rows.map(wholeCard);
}
