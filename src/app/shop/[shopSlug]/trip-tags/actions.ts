"use server";

import { z } from "zod";
import { canPersonManageTripTags } from "@/db/accounts/authz";
import { formValue, readForm, trimmedText } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { createTripLens, deleteTripLens, renameTripLens } from "@/features/trips/trip-lenses";
import { shopPath } from "@/lib/platform/staff-notices";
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
 * 20260904-reef-all-the-way-down, decision 2.
 *
 * The same three actions the fleet has, for the same reason: this is
 * a shop-owned vocabulary with a soft delete, and its notice codes ride the
 * validation redirect names only a validated row so its own editor opens.
 */
export const createTripLensAction = defineAction({
  gate: "staff",
  input: createLensForm,
  run: async (ctx, { name }) => {
    const session = ctx.session;
    const page = shopPath(session.user.shopSlug, "trip-tags");
    await registerBlock(session, canPersonManageTripTags);
    if (!name) {
      return land(`${page}#tag-new`, "lens-invalid", { extra: { lens: "new" } });
    }

    const db = ctx.db;
    await createTripLens(db, session.user.shopId, name);

    return land(page, "lens-created");
  },
});

/** Corrects the word a shop wrote. The slug it was published under does not move. */
export const updateTripLensAction = defineAction({
  gate: "staff",
  input: renameLensForm,
  run: async (ctx, { lensId: rawLensId, name }) => {
    const session = ctx.session;
    const page = shopPath(session.user.shopSlug, "trip-tags");
    await registerBlock(session, canPersonManageTripTags);
    const lensId = typeof rawLensId === "string" ? uuidParam(rawLensId)?.toLowerCase() : null;
    if (!lensId) return land(page, "lens-invalid");
    if (!name) {
      return land(`${page}#tag-${lensId}`, "lens-invalid", { extra: { lens: lensId } });
    }

    const db = ctx.db;
    await renameTripLens(db, session.user.shopId, lensId, name);

    return land(page, "lens-updated");
  },
});

/** Stamps the word and leaves every departure that wore it saying so. */
export const deleteTripLensAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const session = ctx.session;
    const page = shopPath(session.user.shopSlug, "trip-tags");
    await registerBlock(session, canPersonManageTripTags);

    const rawLensId = readForm(lensIdForm, ctx.form).lensId;
    const lensId = typeof rawLensId === "string" ? uuidParam(rawLensId) : null;
    if (!lensId) {
      return land(page, "lens-invalid");
    }

    const db = ctx.db;
    await deleteTripLens(db, session.user.shopId, lensId);

    return land(page, "lens-deleted");
  },
});
