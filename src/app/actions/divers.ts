"use server";

import { z } from "zod";
import { canPersonAddDiver } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { requireStaffSession } from "@/features/accounts/session";
import { createDiver, findLiveDiverIdByEmail } from "@/features/people/divers";
import { parseForm } from "@/features/platform/form-parse";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import { diverSearchPrefill } from "@/lib/people/person-fields";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";

/** What the staffer typed into the search: a name, an email or a phone. */
const searchForm = z.object({ query: z.string().default("") });

/** Create the person behind a staff search and land directly on their record. */
export async function createDiverFromSearchAction(formData: FormData) {
  const staff = await requireStaffSession();
  const db = await getDb();
  const roster = shopPath(staff.user.shopSlug, "divers");
  // Every staff role holds this permission (`canAddDiver`), but the door names it
  // and reads it live, like every other staff write.
  if (!(await canPersonAddDiver(db, staff.user.shopId, staff.user.personId))) {
    revalidateAndRedirect(roster, noticeUrl(roster, "not-authorized"));
  }
  const parsed = parseForm(searchForm, formData);
  const query = parsed.ok ? parsed.data.query.trim() : "";
  const prefill = diverSearchPrefill(query);
  if (!query || Object.keys(prefill).length === 0) {
    revalidateAndRedirect(roster, noticeUrl(roster, "invalid"));
  }

  const person = await createDiver(db, {
    shopId: staff.user.shopId,
    fullName: prefill.name,
    email: prefill.email,
    phone: prefill.phone,
  });
  let personId = person?.id;

  // Choosing "Add diver" for an email that appeared in the search results is
  // still safe: the email is the identity key, so take the staffer to the
  // existing record instead of making a duplicate.
  if (!person && prefill.email) {
    personId = (await findLiveDiverIdByEmail(db, staff.user.shopId, prefill.email)) ?? undefined;
  }

  if (!personId) revalidateAndRedirect(roster, noticeUrl(roster, "invalid"));
  revalidateAndRedirect(roster, `${shopPath(staff.user.shopSlug, "divers", personId)}?edit=1`);
}
