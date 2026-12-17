/**
 * Imported payment evidence, kept out of `orders.ts`: a source row must never pick up Stripe actions or
 * booking-payment effects.
 */

import { and, asc, count, desc, eq, gte, lte } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { personNameMatch } from "@/db/people/person-search";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import { importedPaymentHistory, includingRemoved, peopleWithRemoved } from "@/db/schema/index";
import type { CalendarDate } from "@/lib/time/calendar-date";

const IMPORTED_PAYMENT_HISTORY_PAGE_SIZE = PAGE_SIZE.list;

export type ImportedPaymentHistoryFilter = {
  personId?: string;
  personQuery?: string;
  /** Inclusive: the column has no time of day. */
  from?: CalendarDate;
  to?: CalendarDate;
};

function importedPaymentHistoryWhere(shopId: string, filter: ImportedPaymentHistoryFilter) {
  // The FKs cannot express the composite tenant invariant, so the read fails closed too.
  const conditions = [
    eq(importedPaymentHistory.shopId, shopId),
    eq(peopleWithRemoved.shopId, shopId),
  ];
  if (filter.personId) conditions.push(eq(importedPaymentHistory.personId, filter.personId));
  if (filter.personQuery) conditions.push(personNameMatch(peopleWithRemoved, filter.personQuery));
  if (filter.from) conditions.push(gte(importedPaymentHistory.occurredOn, filter.from));
  if (filter.to) conditions.push(lte(importedPaymentHistory.occurredOn, filter.to));
  return and(...conditions);
}

/** The date inputs apply only to an explicit custom range, so older migrated history stays discoverable. */
export async function listImportedPaymentHistory(
  db: DbExecutor,
  shopId: string,
  filter: ImportedPaymentHistoryFilter = {},
  page: { page?: number; pageSize?: number } = {},
) {
  const where = importedPaymentHistoryWhere(shopId, filter);
  return offsetPage({
    page: page.page,
    pageSize: page.pageSize ?? IMPORTED_PAYMENT_HISTORY_PAGE_SIZE,
    countRows: async () => {
      const [row] = await db
        .select({ total: count() })
        .from(importedPaymentHistory)
        .innerJoin(
          includingRemoved(peopleWithRemoved),
          eq(peopleWithRemoved.id, importedPaymentHistory.personId),
        )
        .where(where);
      return row?.total ?? 0;
    },
    fetchRows: async (offset, limit) =>
      db
        .select({ history: importedPaymentHistory, person: peopleWithRemoved })
        .from(importedPaymentHistory)
        .innerJoin(
          includingRemoved(peopleWithRemoved),
          eq(peopleWithRemoved.id, importedPaymentHistory.personId),
        )
        .where(where)
        // Dates are not unique; importedAt and id make page boundaries stable.
        .orderBy(
          desc(importedPaymentHistory.occurredOn),
          desc(importedPaymentHistory.importedAt),
          asc(peopleWithRemoved.fullName),
          desc(importedPaymentHistory.id),
        )
        .limit(limit)
        .offset(offset),
  });
}
