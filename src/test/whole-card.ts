import { type SQL, sql } from "drizzle-orm";
import { asText } from "@/db/platform/sql-values";
import { type cards, peopleWithRemoved, personRoles } from "@/db/schema";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { nowDate } from "@/lib/time/clock";

type CardRow = typeof cards.$inferInsert;
type WholeCardRow<T extends CardRow> = Omit<T, "reviewedByPersonId" | "issuedByPersonId"> & {
  reviewedByPersonId: string | SQL | null;
  issuedByPersonId: string | SQL | null;
};

export function staffOtherThan(shopId: string, cardholderId: string): SQL<string> {
  return sql`(select ${personRoles.personId} from ${personRoles}
    join ${peopleWithRemoved} on ${peopleWithRemoved.id} = ${personRoles.personId}
    where ${peopleWithRemoved.shopId} = ${shopId}
      and ${peopleWithRemoved.deletedAt} is null
      and ${personRoles.personId} <> ${cardholderId}
      and ${personRoles.role} in (${sql.join(
        STAFF_ROLES.map((role) => sql`${role}`),
        sql`, `,
      )})
    order by ${personRoles.personId} limit 1)`.mapWith(asText);
}

export function wholeCard<T extends CardRow>(row: T): WholeCardRow<T> {
  const evidenced = Boolean(row.importedAt || row.issuedByShopAt);
  const reviewedAt =
    "reviewedAt" in row
      ? (row.reviewedAt ?? null)
      : row.reviewedByPersonId || (row.status === "verified" && !evidenced)
        ? nowDate()
        : null;
  const staff = staffOtherThan(row.shopId, row.personId);
  return {
    ...row,
    reviewedAt,
    reviewedByPersonId: reviewedAt ? (row.reviewedByPersonId ?? staff) : null,
    issuedByPersonId: row.issuedByShopAt ? (row.issuedByPersonId ?? staff) : null,
    deletionKind: row.deletedAt ? (row.deletionKind ?? "system") : null,
  };
}

export function wholeCards<T extends CardRow>(rows: T[]): WholeCardRow<T>[] {
  return rows.map(wholeCard);
}
