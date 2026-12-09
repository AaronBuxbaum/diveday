"use server";

/** The departure's internal notes: add one, delete it softly, and put it back. */

import { z } from "zod";
import { addInternalNote, deleteInternalNote, restoreInternalNote } from "@/db/platform/operations";
import { text } from "@/features/platform/form-parse";
import { arrive, defineAction, defineAnswer, land } from "@/features/platform/server-action";
import { noticeUrl } from "@/lib/platform/staff-notices";
import { requireRosterBooking } from "./roster-booking";
import { tripBound, tripPage } from "./trip-config";

const addNoteForm = z.object({ bookingId: text(), note: text() });
const noteIdForm = z.object({ noteId: text() });

/**
 * Adds a note **without navigating.** A note is written from a textarea inside
 * an open `<details>` two thirds of the way down a roster card, and the
 * `revalidateAndRedirect(...?notice=note-added)` this used to end with was a
 * real navigation: the page returned scrolled to its top with every disclosure
 * on it shut, so the staffer who had just written one note about diver seven
 * had to find diver seven again to write the second. `revalidatePath` alone
 * re-renders the same page in place — the note appears in the list directly
 * above the box it was typed in, which is the confirmation the banner was
 * standing in for (docs/design/forms-and-controls.md; design principle 9).
 * The form is keyed on the note count in `RosterSection`, so landing one
 * clears the box.
 *
 * A refusal still redirects: an empty or over-long note leaves nothing on the
 * page to read the outcome from, so it keeps the banner it has always had.
 */
export const addInternalNoteAction = defineAnswer({
  gate: "staff",
  bound: tripBound,
  input: addNoteForm,
  run: async (ctx, { bookingId, note: body }, tripId) => {
    const back = tripPage(ctx, tripId);
    const { db, shopId, personId } = ctx;
    await requireRosterBooking(db, shopId, tripId, bookingId, noticeUrl(back, "invalid"));
    const saved = await addInternalNote(db, {
      shopId,
      tripId,
      actorPersonId: personId,
      bookingId,
      body,
    });
    if (!saved) arrive(land(back, "invalid"));
    ctx.revalidate(back);
  },
});

/**
 * Land-then-undo (docs/design/principles.md §7): the note is a purely
 * reversible edit — recreating it is exactly what a text note supports — so
 * this lands immediately instead of holding for a blocking confirm. The delete
 * is soft, and only the note's id rides along in the redirect so the toast on
 * the next render can offer a one-tap restore: never its words, which a typed
 * URL could otherwise choose.
 */
export const deleteInternalNoteAction = defineAction({
  gate: "staff",
  bound: tripBound,
  input: noteIdForm,
  run: async (ctx, { noteId }, tripId) => {
    const back = tripPage(ctx, tripId);
    const result = await deleteInternalNote(ctx.db, {
      shopId: ctx.shopId,
      tripId,
      actorPersonId: ctx.personId,
      noteId,
    });
    return result.deleted
      ? land(back, "note-deleted", { extra: { noteId: result.noteId } })
      : land(back, "invalid");
  },
});

/**
 * Undo a note delete from the land-then-undo toast: the same row back, by its
 * id, among this departure's deleted booking notes (`restoreInternalNote`),
 * written to the trail under this staffer.
 */
export const restoreInternalNoteAction = defineAction({
  gate: "staff",
  bound: tripBound,
  input: noteIdForm,
  run: async (ctx, { noteId }, tripId) => {
    const restored = await restoreInternalNote(ctx.db, {
      shopId: ctx.shopId,
      tripId,
      actorPersonId: ctx.personId,
      noteId,
    });
    return land(tripPage(ctx, tripId), restored ? "note-added" : "invalid");
  },
});
