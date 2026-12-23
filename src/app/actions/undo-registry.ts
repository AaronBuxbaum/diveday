import {
  restoreDiverCard,
  restoreDiverNote,
  restoreDiverRemoval,
} from "@/app/shop/[shopSlug]/divers/[personId]/undo-inverses";
import {
  restoreConservationRecord,
  restoreTeachingNote,
} from "@/app/shop/[shopSlug]/trips/[id]/undo-inverses";
import type { ActionContext } from "@/features/platform/server-action";
import type { UndoOffer } from "@/features/platform/undo";

/**
 * **Every Undo's inverse, by kind** — the registry the one generic `undoAction` dispatches through,
 * shaped like `HELD_SEND_KINDS`.
 */
export function takeBack(ctx: ActionContext, offer: UndoOffer): Promise<never> {
  switch (offer.undo) {
    case "diver-card":
      return restoreDiverCard(ctx, offer);
    case "diver-note":
      return restoreDiverNote(ctx, offer);
    case "diver-removal":
      return restoreDiverRemoval(ctx, offer);
    case "trip-conservation":
      return restoreConservationRecord(ctx, offer);
    case "course-teaching-note":
      return restoreTeachingNote(ctx, offer);
  }
}
