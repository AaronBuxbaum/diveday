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
import type { UndoKind, UndoOffer, UndoOfferOf } from "@/features/platform/undo";

/**
 * **Every Undo's inverse, by kind** — the registry the one generic `undoAction` dispatches through,
 * shaped like `HELD_SEND_KINDS`.
 */
const UNDO_INVERSES: {
  readonly [K in UndoKind]: (ctx: ActionContext, offer: UndoOfferOf<K>) => Promise<never>;
} = {
  "diver-card": restoreDiverCard,
  "diver-note": restoreDiverNote,
  "diver-removal": restoreDiverRemoval,
  "trip-conservation": restoreConservationRecord,
  "course-teaching-note": restoreTeachingNote,
};

/** Runs the offer's inverse. */
export function takeBack(ctx: ActionContext, offer: UndoOffer): Promise<never> {
  const inverse = UNDO_INVERSES[offer.undo] as (
    ctx: ActionContext,
    offer: UndoOffer,
  ) => Promise<never>;
  return inverse(ctx, offer);
}
