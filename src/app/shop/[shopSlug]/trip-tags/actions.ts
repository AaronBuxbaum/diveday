"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { canPersonManageTripTags } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { requireStaffSession } from "@/features/accounts/session";
import { formValue, readForm, trimmedText } from "@/features/platform/form-parse";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import { createTripLens, deleteTripLens, renameTripLens } from "@/features/trips/trip-lenses";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import { LENS_NAME_MAX } from "@/lib/trips/trip-lenses";
import { registerBlock } from "../register-block";

/** A tag's name as typed, trimmed and cut to the longest a tag may be. */
const lensName = () => trimmedText().transform((name) => name.slice(0, LENS_NAME_MAX));
const createLensForm = z.object({ name: lensName() });
const renameLensForm = z.object({ lensId: formValue(), name: lensName() });
const lensIdForm = z.object({ lensId: formValue() });

/**
 * **The shop's trip tags** — ADR
 * 20260904-reef-all-the-way-down, decision 2 (issue #1162).
 *
 * The same three actions the fleet has, for the same reason: this is
 * a shop-owned vocabulary with a soft delete, and its notice codes ride the
 * validation redirect names only a validated row so its own editor opens.
 */
export async function createTripLensAction(formData: FormData) {
  const session = await requireStaffSession();
  const page = shopPath(session.user.shopSlug, "trip-tags");
  await registerBlock(session, canPersonManageTripTags);

  const { name } = readForm(createLensForm, formData);
  if (!name) {
    redirect(noticeUrl(`${page}#tag-new`, "lens-invalid", { lens: "new" }));
  }

  const db = await getDb();
  await createTripLens(db, session.user.shopId, name);

  revalidateAndRedirect(page, noticeUrl(page, "lens-created"));
}

/** Corrects the word a shop wrote. The slug it was published under does not move. */
export async function updateTripLensAction(formData: FormData) {
  const session = await requireStaffSession();
  const page = shopPath(session.user.shopSlug, "trip-tags");
  await registerBlock(session, canPersonManageTripTags);

  const { lensId: rawLensId, name } = readForm(renameLensForm, formData);
  const lensId = typeof rawLensId === "string" ? uuidParam(rawLensId)?.toLowerCase() : null;
  if (!lensId) redirect(noticeUrl(page, "lens-invalid"));
  if (!name) {
    redirect(noticeUrl(`${page}#tag-${lensId}`, "lens-invalid", { lens: lensId }));
  }

  const db = await getDb();
  await renameTripLens(db, session.user.shopId, lensId, name);

  revalidateAndRedirect(page, noticeUrl(page, "lens-updated"));
}

/** Stamps the word and leaves every departure that wore it saying so. */
export async function deleteTripLensAction(formData: FormData) {
  const session = await requireStaffSession();
  const page = shopPath(session.user.shopSlug, "trip-tags");
  await registerBlock(session, canPersonManageTripTags);

  const rawLensId = readForm(lensIdForm, formData).lensId;
  const lensId = typeof rawLensId === "string" ? uuidParam(rawLensId) : null;
  if (!lensId) {
    redirect(noticeUrl(page, "lens-invalid"));
  }

  const db = await getDb();
  await deleteTripLens(db, session.user.shopId, lensId);

  revalidateAndRedirect(page, noticeUrl(page, "lens-deleted"));
}
