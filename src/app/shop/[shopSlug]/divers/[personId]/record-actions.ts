"use server";
import { z } from "zod";
import { canPerson } from "@/db/accounts/authz";
import { type DiverMergeChoices, mergeDiverRecords } from "@/db/people/diver-merge";
import { DIVER_MERGE_FIELDS } from "@/db/people/diver-merge-preview";
import { getMergedIntoPersonId } from "@/db/people/people";
import { countCrewDeparturesNotHome } from "@/db/trips/trips";
import { deleteDiver, getDiverProfile } from "@/features/people/divers";
import { formValue, readForm, text, trimmedText } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { undoParams } from "@/features/platform/undo";
import { anonymizeDiver } from "@/features/records/anonymize";
import { eraseGuardianEmail } from "@/features/records/guardian-erasure";
import { toEmail } from "@/lib/people/email";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import { backTo, diverBound, requireDiverActionContext } from "./action-helpers";

/**
 * Merge the route's diver into the record posted as `survivorId`, from the side-by-side preview
 * (`merge/[survivorId]`).
 */
/** The survivor, the acknowledgement, and a `keep_<field>` choice per merge field. */
const mergeForm = z.object({ survivorId: text(), acknowledgement: text() }).catchall(formValue());
const eraseForm = z.object({ confirmName: trimmedText() });
const guardianEmailForm = z.object({ email: trimmedText(), confirmEmail: trimmedText() });

export const mergeDiverAction = defineAction({
  gate: "staff",
  bound: diverBound,
  input: mergeForm,
  run: async (ctx, form, rawPersonId) => {
    const context = await requireDiverActionContext(
      ctx,
      rawPersonId,
      "not-authorized-merge",
      "merge",
    );
    const { base, db, staff, personId } = context;
    if (!(await canPerson(db, staff.user.shopId, staff.user.personId, "mergeDiver"))) {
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
  run: async (ctx, _input, rawPersonId) => {
    const context = await requireDiverActionContext(
      ctx,
      rawPersonId,
      "not-authorized-delete",
      "remove",
    );
    const { base, db, staff, personId } = context;
    // Soft-deleting a person frees their email and pulls them from shop work —
    // owner/manager only (H-20260724-staff-role-reach, ADR 20260724-role-authorization).
    if (!(await canPerson(db, staff.user.shopId, staff.user.personId, "deleteDiver"))) {
      return land(backTo(base, "not-authorized-delete", "remove"));
    }
    // Someone who also works here and is crew on a boat ahead or still out would stay on that
    // manifest, and in its crew ratio, after leaving every picker and sign-in, and could no longer
    // be counted back in at roll call.
    if ((await countCrewDeparturesNotHome(db, staff.user.shopId, personId)) > 0) {
      return land(backTo(base, "remove-crew-upcoming", "remove"));
    }
    const deleted = await deleteDiver(db, staff.user.shopId, personId);
    const roster = shopPath(staff.user.shopSlug, "divers");
    return land(
      // No hand-rolled `encodeURIComponent` any more — `noticeUrl` escapes every value it merges.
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

/** Erase a diver's personal and medical data (ADR 20260802-diver-data-erasure). */
export const erasePersonAction = defineAction({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, rawPersonId) => {
    const context = await requireDiverActionContext(
      ctx,
      rawPersonId,
      "not-authorized-erase",
      "erase",
    );
    const { base, db, staff, personId } = context;
    if (!(await canPerson(db, staff.user.shopId, staff.user.personId, "erasePersonalData"))) {
      return land(backTo(base, "not-authorized-erase", "erase"));
    }
    // `includeRemoved`: a diver already off the active roster is exactly who an
    // erasure request tends to name, and without this the name check reads null
    // and reports a mismatch against a record that is right there on screen.
    const profile = await getDiverProfile(db, staff.user.shopId, personId, {
      includeRemoved: true,
    });
    // **An erasure runs on a deleted record only**, which is the same rule the page renders by.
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
    // "Erased" and "erased, but Stripe still owes something" are different facts, and a compliance
    // action must not report the weaker one as the stronger (ADR
    // 20260803-processor-erasure-obligations).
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
 */
export const eraseGuardianEmailAction = defineAction({
  gate: "staff",
  bound: diverBound,
  input: guardianEmailForm,
  run: async (ctx, { email, confirmEmail: typed }, rawPersonId) => {
    const context = await requireDiverActionContext(
      ctx,
      rawPersonId,
      "not-authorized-guardian-email",
      "guardian-email",
    );
    const { base, db, staff, personId } = context;
    if (!(await canPerson(db, staff.user.shopId, staff.user.personId, "erasePersonalData"))) {
      return land(backTo(base, "not-authorized-guardian-email", "guardian-email"));
    }
    if (!email || toEmail(typed) !== toEmail(email)) {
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
