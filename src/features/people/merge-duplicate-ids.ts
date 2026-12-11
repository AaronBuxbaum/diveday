import { sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { activeDiverWhere } from "@/db/people/diver-merge";
import { peopleWithRemoved, personRoles } from "@/db/schema";
import { diverDuplicateReasons } from "@/lib/people/diver-duplicates";

/**
 * Of the roster rows on one page, the ones with a likely duplicate anywhere in the shop. The
 * roster only needs the ids: the record page does the candidate query with the reasons and
 * contact details.
 *
 * Asked about the page's ids only, so a page turn after a five-thousand-diver import reads
 * the page's partners rather than the roster. The database pairs each page row with every
 * active diver sharing a loose key (the email lowercased, the phone's digits, the name without
 * accents, case, spaces or punctuation), a superset of the exact keys; the pairwise check that
 * lets two different birth dates veto a name match then runs on those few pairs here.
 */
export async function listDiverMergeDuplicateIds(
  db: AppDb,
  shopId: string,
  pageIds: readonly string[],
): Promise<string[]> {
  if (pageIds.length === 0) return [];
  const result = await db.execute<PairRow>(sql`
    with active as (
      select ${peopleWithRemoved.id} as id,
             ${peopleWithRemoved.fullName} as full_name,
             ${peopleWithRemoved.email} as email,
             ${peopleWithRemoved.phone} as phone,
             ${peopleWithRemoved.dateOfBirth}::text as date_of_birth,
             nullif(lower(btrim(${peopleWithRemoved.email})), '') as email_key,
             nullif(regexp_replace(coalesce(${peopleWithRemoved.phone}, ''), '[^0-9]', '', 'g'), '') as phone_key,
             nullif(regexp_replace(lower(immutable_unaccent(${peopleWithRemoved.fullName})), '[[:space:][:punct:]’]+', '', 'g'), '') as name_key
        from ${peopleWithRemoved}
        join ${personRoles} on ${personRoles.personId} = ${peopleWithRemoved.id}
       where ${activeDiverWhere(shopId)}
    )
    select page.id as page_id,
           page.full_name as page_full_name, page.email as page_email,
           page.phone as page_phone, page.date_of_birth as page_date_of_birth,
           other.full_name, other.email, other.phone, other.date_of_birth
      from active page
      join active other
        on other.id <> page.id
       and (other.email_key = page.email_key
            or other.phone_key = page.phone_key
            or other.name_key = page.name_key)
     where page.id in ${pageIds}
  `);
  const rows = (Array.isArray(result) ? result : (result.rows ?? [])) as PairRow[];
  const duplicateIds = new Set<string>();
  for (const row of rows) {
    const page = {
      fullName: row.page_full_name,
      email: row.page_email,
      phone: row.page_phone,
      dateOfBirth: row.page_date_of_birth,
    };
    const other = {
      fullName: row.full_name,
      email: row.email,
      phone: row.phone,
      dateOfBirth: row.date_of_birth,
    };
    if (diverDuplicateReasons(page, other).length > 0) duplicateIds.add(row.page_id);
  }
  return [...duplicateIds].sort();
}

type PairRow = {
  page_id: string;
  page_full_name: string;
  page_email: string | null;
  page_phone: string | null;
  page_date_of_birth: string | null;
  full_name: string;
  email: string | null;
  phone: string | null;
  date_of_birth: string | null;
};
