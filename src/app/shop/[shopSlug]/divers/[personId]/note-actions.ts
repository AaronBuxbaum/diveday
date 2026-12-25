"use server";

import { z } from "zod";
import { addDiverNote, deleteDiverNote } from "@/db/platform/internal-notes";
import { readForm, text } from "@/features/platform/form-parse";
import { arrive, defineAction, defineAnswer, land } from "@/features/platform/server-action";
import { undoParams } from "@/features/platform/undo";
import { noticeUrl } from "@/lib/platform/staff-notices";
import { backTo, diverBound, requireDiverActionContext } from "./action-helpers";

const noteForm = z.object({ note: text() });
const noteIdForm = z.object({ noteId: text() });

/**
 * Add a note to the diver record. The successful path revalidates in place so the new line appears
 * beside the field that was just used; the refusal path lands on the Notes anchor with the same
 * section-scoped status treatment as the other long-form record editors.
 */
export const addDiverNoteAction = defineAnswer({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, rawPersonId) => {
    const context = await requireDiverActionContext(
      ctx,
      rawPersonId,
      "not-authorized-notes",
      "notes",
    );
    const { base, db, staff, personId } = context;
    const note = await addDiverNote(db, {
      shopId: staff.user.shopId,
      personId,
      actorPersonId: staff.user.personId,
      body: readForm(noteForm, ctx.form).note,
    });
    if (!note) arrive(land(backTo(base, "invalid", "notes")));
    ctx.revalidate(base);
  },
});

/** Delete a person-scoped note, softly, and offer it back by id as a one-tap Undo (`src/features/platform/undo.ts`). */
export const deleteDiverNoteAction = defineAction({
  gate: "staff",
  bound: diverBound,
  run: async (ctx, _input, rawPersonId) => {
    const context = await requireDiverActionContext(
      ctx,
      rawPersonId,
      "not-authorized-notes",
      "notes",
    );
    const { base, db, staff, personId } = context;
    const noteId = readForm(noteIdForm, ctx.form).noteId;
    const deleted = await deleteDiverNote(db, {
      shopId: staff.user.shopId,
      personId,
      actorPersonId: staff.user.personId,
      noteId,
    });
    return land(
      deleted
        ? noticeUrl(
            `${base}#notes`,
            "note-deleted",
            undoParams({ undo: "diver-note", undoPerson: personId, undoNote: noteId }) ?? {},
          )
        : backTo(base, "invalid", "notes"),
    );
  },
});
