"use server";
import { z } from "zod";
import {
  canPersonDeleteDiver,
  canPersonErasePersonalData,
  canPersonMergeDiver,
} from "@/db/accounts/authz";
import {
  DIVER_MERGE_FIELDS,
  type DiverMergeChoices,
  mergeDiverRecords,
} from "@/db/people/diver-merge";
import { getMergedIntoPersonId } from "@/db/people/people";
import { countCrewDeparturesNotHome } from "@/db/trips/trips";
import { deleteDiver, getDiverProfile } from "@/features/people/divers";
import { formValue, readForm, text, trimmedText } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { undoParams } from "@/features/platform/undo";
import { anonymizeDiver } from "@/features/records/anonymize";
import { eraseGuardianEmail } from "@/features/records/guardian-erasure";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import { backTo, diverBound, requireDiverActionContext } from "./action-helpers";

/**
 * Merge the route's diver into the record posted as `survivorId`, from the
 * side-by-side preview (`merge/[survivorId]`). Every posted value is untrusted:
 * the survivor id is parsed as a uuid, each field choice is read only as
 * `"source"` (anything else keeps the kept record's value), and the domain
 * transaction checks the shop, both records' state, the diver role, a shared
 * departure, the different-people acknowledgement and live owner/manager
 * authorization again before moving anything. A refusal lands back on the
 * preview beside the button, so the staffer reads it where they decided.
 */
/** The survivor, the acknowledgement, and a `keep_<field>` choice per merge field. */
const mergeForm = z.object({ survivorId: text(), acknowledgement: text() }).catchall(formValue());
const eraseForm = z.object({ confirmName: trimmedText() });
const guardianEmailForm = z.object({ email: trimmedText(), confirmEmail: trimmedText() });

export const mergeDiverAction = defineAction({
  gate: "staff",
  bound: diverBound,
  input: mergeForm,
  run: async (ctx, form, personId) => {
    const context = await requireDiverActionContext(ctx, personId, "not-authorized-merge", "merge");
    personId = context.personId;
    const { base, db, staff } = context;
    if (!(await canPersonMergeDiver(db, staff.user.shopId, staff.user.personId))) {
      return land(backTo(base, "not-authorized-merge"));
    }
    const survivorId = uuidParam(form.survivorId);
    if (!survivorId || survivorId === personId) {
      return land(backTo(base, "merge-invalid", "merge"));
    }
    const choices: DiverMergeChoices = {};
    for (const field of DIVER_MERGE_FIELDS) {
      if (form[`keep_${field}`] === "source") choices[field] = "source";
    }

    const result = await mergeDiverRecords({
      db,
      shopId: staff.user.shopId,
      personId,
      survivorId,
      actorPersonId: staff.user.personId,
      choices,
      // The checkbox posts the acknowledgement the staffer read, and only when ticked.
      acknowledged: form.acknowledgement || undefined,
    });
    if (!result.ok) {
      if (result.reason === "not_authorized") {
        return land(backTo(base, "not-authorized-merge"));
      }
      // A staff record has no preview to return to (the page answers it 404).
      if (result.reason === "not_found" || result.reason === "staff_record") {
        return land(backTo(base, "merge-invalid", "merge"));
      }
      const preview = shopPath(staff.user.shopSlug, "divers", personId, "merge", survivorId);
      return land(
        noticeUrl(preview, `merge-${result.reason}`, {
          form: "merge",
          // The departure the conflict is on, by id only: the page reads its
          // title and time from the shop's own trips.
          trip: result.conflictTripId,
        }),
      );
    }

    const survivorBase = shopPath(staff.user.shopSlug, "divers", result.survivorId);
    return land(survivorBase, "merged");
  },
});

export const deletePersonAction = defineAction({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, personId) => {
    const context = await requireDiverActionContext(
      ctx,
      personId,
      "not-authorized-delete",
      "remove",
    );
    personId = context.personId;
    const { base, db, staff } = context;
    // Soft-deleting a person frees their email and pulls them from shop work —
    // owner/manager only (H-20260724-staff-role-reach, ADR 20260724-role-authorization).
    if (!(await canPersonDeleteDiver(db, staff.user.shopId, staff.user.personId))) {
      return land(backTo(base, "not-authorized-delete", "remove"));
    }
    // Someone who also works here and is crew on a boat ahead or still out would
    // stay on that manifest, and in its crew ratio, after leaving every picker
    // and sign-in, and could no longer be counted back in at roll call. They
    // come off those boats, or the boat comes home, first.
    if ((await countCrewDeparturesNotHome(db, staff.user.shopId, personId)) > 0) {
      return land(backTo(base, "remove-crew-upcoming", "remove"));
    }
    const deleted = await deleteDiver(db, staff.user.shopId, personId);
    const roster = shopPath(staff.user.shopSlug, "divers");
    return land(
      // No hand-rolled `encodeURIComponent` any more — `noticeUrl` escapes every
      // value it merges.
      deleted
        ? noticeUrl(
            roster,
            "deleted",
            undoParams({ undo: "diver-removal", undoPerson: personId, undoFrom: "roster" }) ?? {},
          )
        : base,
    );
  },
});

/**
 * Erase a diver's personal and medical data (ADR 20260802-diver-data-erasure).
 *
 * Unlike removal, this cannot be undone and there is no notice offering to undo
 * it. Four things stand between a mis-click and an irreversible write: the gate
 * is owner-only and re-read from the database, `anonymizeDiver` re-checks it
 * again for itself, the diver must already be **deleted**, and the staffer must
 * type the diver's name to confirm — the confirmation is verified here against
 * the stored record, not trusted from a hidden field the form could have
 * carried unchanged.
 */
export const erasePersonAction = defineAction({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, personId) => {
    const context = await requireDiverActionContext(ctx, personId, "not-authorized-erase", "erase");
    personId = context.personId;
    const { base, db, staff } = context;
    if (!(await canPersonErasePersonalData(db, staff.user.shopId, staff.user.personId))) {
      return land(backTo(base, "not-authorized-erase", "erase"));
    }
    // `includeRemoved`: a diver already off the active roster is exactly who an
    // erasure request tends to name, and without this the name check reads null
    // and reports a mismatch against a record that is right there on screen.
    const profile = await getDiverProfile(db, staff.user.shopId, personId, {
      includeRemoved: true,
    });
    // **An erasure runs on a deleted record only**, which is the same rule the
    // page renders by. Deleting first is reversible, it is the state an erasure
    // request describes anyway, and it makes the one-way write a second decision
    // rather than a scroll to the bottom of a record somebody opened for another
    // reason. Enforced here and not only in the page, because a tab left open on
    // a record that was deleted and then restored would otherwise post an erase
    // at a diver who is back on the roster.
    //
    // The refusal carries no `?form=`: on a live record the erase section is not
    // rendered at all, so an outcome filed under `erase` would land in a section
    // that does not exist. It reads in the page banner, above the Delete control
    // it is asking the staffer to use.
    //
    // A record that reads back as nothing at all falls through to the name check
    // below, which is the honest answer for it: there is no name to match.
    if (profile && !profile.person.deletedAt) {
      return land(backTo(base, "erase-requires-delete"));
    }
    const typed = readForm(eraseForm, ctx.form).confirmName;
    if (!profile || typed.toLowerCase() !== profile.person.fullName.trim().toLowerCase()) {
      return land(backTo(base, "erase-name-mismatch", "erase"));
    }
    const result = await anonymizeDiver(db, {
      shopId: staff.user.shopId,
      personId,
      actorPersonId: staff.user.personId,
      confirmation: { name: typed, requireDeleted: true },
    });
    if (!result.ok && result.reason === "merged") {
      const survivor =
        (await getMergedIntoPersonId(db, staff.user.shopId, personId)) ?? result.survivorId;
      const kept = ctx.path("divers", survivor);
      return land(kept, "merged-record-moved");
    }
    if (!result.ok && result.reason === "requires_delete") {
      return land(backTo(base, "erase-requires-delete"));
    }
    if (!result.ok && result.reason === "name_mismatch") {
      return land(backTo(base, "erase-name-mismatch", "erase"));
    }
    // The erasure waits for a held incident's evidence.
    if (!result.ok && result.reason === "incident_hold") {
      return land(backTo(base, "erase-incident-hold", "erase"));
    }
    // "Erased" and "erased, but Stripe still owes something" are different facts,
    // and a compliance action must not report the weaker one as the stronger
    // (ADR 20260803-processor-erasure-obligations). The outstanding work is on the
    // reports page; this notice is what sends someone to look.
    const erasedNotice =
      result.ok && (result.owedProcessorErasures > 0 || result.owedMediaDeletions > 0)
        ? "erased-processor-owed"
        : "erased";
    const roster = shopPath(staff.user.shopSlug, "divers");
    return land(
      result.ok ? noticeUrl(roster, erasedNotice) : backTo(base, "erase-refused", "erase"),
    );
  },
});

/**
 * **Erase a co-signing guardian's email address, and nothing else**
 * (H-20261007-guardian-email-erasure).
 *
 * The same owner-only gate as the diver's erasure, re-read here and again
 * inside `eraseGuardianEmail`, because a server action is reachable without the
 * page that draws its form. The staffer types the address to confirm, and it
 * is compared with the one the form named — never trusted alone — while the
 * domain call refuses any address that is not on this diver's releases in this
 * shop. Unlike the diver's erasure it runs on a live record: the minor stays a
 * diver, and only the parent's address goes.
 */
export const eraseGuardianEmailAction = defineAction({
  gate: "staff",
  bound: diverBound,
  input: guardianEmailForm,
  run: async (ctx, { email, confirmEmail: typed }, personId) => {
    const context = await requireDiverActionContext(
      ctx,
      personId,
      "not-authorized-guardian-email",
      "guardian-email",
    );
    personId = context.personId;
    const { base, db, staff } = context;
    if (!(await canPersonErasePersonalData(db, staff.user.shopId, staff.user.personId))) {
      return land(backTo(base, "not-authorized-guardian-email", "guardian-email"));
    }
    if (!email || typed.toLowerCase() !== email.toLowerCase()) {
      return land(backTo(base, "guardian-email-mismatch", "guardian-email"));
    }
    const result = await eraseGuardianEmail(db, {
      shopId: staff.user.shopId,
      personId,
      email,
      actorPersonId: staff.user.personId,
    });
    const notice = result.ok
      ? "guardian-email-erased"
      : result.reason === "not_authorized"
        ? "not-authorized-guardian-email"
        : "guardian-email-not-found";
    return land(backTo(base, notice, "guardian-email"));
  },
});
