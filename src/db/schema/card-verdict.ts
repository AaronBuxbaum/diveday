import { sql } from "drizzle-orm";
import { check, type PgColumn } from "drizzle-orm/pg-core";

type CardVerdictColumns = {
  status: PgColumn;
  reviewedAt: PgColumn;
  reviewedByPersonId: PgColumn;
  importedAt: PgColumn;
  issuedByShopAt: PgColumn;
  issuedByPersonId: PgColumn;
  agencyCheckVerdict: PgColumn;
  agencyCheckVerdictAt: PgColumn;
  agencyCheckVerdictByPersonId: PgColumn;
  deletedAt: PgColumn;
  deletedByPersonId: PgColumn;
  deletionKind: PgColumn;
};

export function cardVerdictChecks(table: CardVerdictColumns) {
  return [
    check(
      "cards_verified_has_evidence",
      sql`${table.status}::text <> 'verified' or ${table.reviewedAt} is not null or ${table.importedAt} is not null or ${table.issuedByShopAt} is not null`,
    ),
    check(
      "cards_review_whole",
      sql`(${table.reviewedAt} is null) = (${table.reviewedByPersonId} is null)`,
    ),
    check(
      "cards_agency_verdict_whole",
      sql`(${table.agencyCheckVerdict} is null) = (${table.agencyCheckVerdictAt} is null) and (${table.agencyCheckVerdict} is null) = (${table.agencyCheckVerdictByPersonId} is null)`,
    ),
    check(
      "cards_deletion_whole",
      sql`(${table.deletedAt} is null) = (${table.deletionKind} is null) and (${table.deletedByPersonId} is null or ${table.deletedAt} is not null) and (${table.deletionKind}::text is distinct from 'staff' or ${table.deletedByPersonId} is not null)`,
    ),
    check(
      "cards_issue_whole",
      sql`(${table.issuedByShopAt} is null) = (${table.issuedByPersonId} is null)`,
    ),
  ];
}
