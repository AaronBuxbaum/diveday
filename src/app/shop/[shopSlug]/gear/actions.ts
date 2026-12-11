"use server";

import { z } from "zod";
import {
  checkOutGearReservation,
  createGearItem,
  releaseGearReservation,
  restoreGearItem,
  returnGearReservation,
} from "@/db/gear/gear";
import { single } from "@/features/platform/form-parse";
import {
  type ActionContext,
  defineAction,
  land,
  reasonNotice,
} from "@/features/platform/server-action";
import { GEAR_KIND_ORDER, type GearItemKind } from "@/lib/gear/gear";
import { RENTAL_FIT_TEXT_LIMITS } from "@/lib/gear/rentals";

// Copied, because `GEAR_KIND_ORDER` is `as const` so a gear kind with no
// fleet position is a compile error; zod's `enum` wants a mutable non-empty tuple.
const kindValues = [...GEAR_KIND_ORDER] as [GearItemKind, ...GearItemKind[]];

const unitFormSchema = z.object({
  kind: single(z.enum(kindValues)),
  label: single(z.string().trim().max(80)),
  // **The fit cap, not a number that happens to match it.** A unit's size is
  // copied verbatim into `rental_fit_profiles.bcd_size` and its siblings by
  // `keepRentalFitAction`, where every form caps at `RENTAL_FIT_TEXT_LIMITS.size`
  // and re-posts what is stored. A wider cap here would store a size that makes
  // that diver's whole fit form unsaveable.
  size: single(z.string().trim().max(RENTAL_FIT_TEXT_LIMITS.size)),
  serialNumber: single(z.string().trim().max(80)),
  brandModel: single(z.string().trim().max(120)),
  purchasedOn: single(z.string().trim().max(10)),
});

export const createGearItemAction = defineAction({
  gate: "staff",
  input: unitFormSchema,
  // A refusal names its field where one is to blame, so it renders beside that
  // box with the rest of the form still typed.
  invalid: ({ path }, { fields }) =>
    land(path("gear"), fields[0] === "purchasedOn" ? "invalid-date" : "invalid"),
  async run({ db, shopId, path }, fields) {
    const outcome = await createGearItem(db, { shopId, ...fields });
    return outcome.ok
      ? land(path("gear"), "added")
      : land(path("gear"), reasonNotice(outcome.reason));
  },
});

/**
 * Put a deleted unit back — the undo toast's action, and the Deleted list's.
 * It clears the stamp on the row the shop already had, so the unit returns
 * with its service history and its rental windows attached.
 */
export const restoreGearItemAction = defineAction({
  gate: "staff",
  input: z.object({ gearItemId: single(z.uuid()) }),
  invalid: ({ path }) => land(path("gear"), "invalid"),
  async run({ db, shopId, path }, { gearItemId }) {
    const outcome = await restoreGearItem(db, { shopId, gearItemId });
    if (outcome.ok) return land(path("gear"), "restored");
    // A tag collision on the way back is its own code: plain `duplicate-label`
    // is the add form's refusal and would render on that form's Tag field,
    // pointing a staffer at a box they never typed in.
    return outcome.reason === "duplicate_label"
      ? land(path("gear"), "restore-duplicate-label")
      : land(path("gear"), reasonNotice(outcome.reason));
  },
});

const reservationForm = z.object({
  reservationId: single(z.uuid()),
  gearItemId: single(z.uuid().optional()),
});

/**
 * A reservation verb, from the register or from a unit's own page. A form that
 * posts its `gearItemId` lands back on that unit; a missing reservation is not a
 * missing unit, so the unit page still exists and renders the refusal.
 */
function reservationVerb(
  success: "returned" | "checked-out" | "released",
  act: (ctx: ActionContext, reservationId: string) => ReturnType<typeof returnGearReservation>,
) {
  return {
    gate: "staff" as const,
    input: reservationForm,
    invalid: ({ path }: ActionContext) => land(path("gear"), "invalid"),
    async run(ctx: ActionContext, { reservationId, gearItemId }: z.infer<typeof reservationForm>) {
      const page = gearItemId ? ctx.path("gear", gearItemId) : ctx.path("gear");
      const outcome = await act(ctx, reservationId);
      return outcome.ok ? land(page, success) : land(page, reasonNotice(outcome.reason));
    },
  };
}

export const returnGearReservationAction = defineAction(
  reservationVerb("returned", ({ db, shopId }, reservationId) =>
    returnGearReservation(db, { shopId, reservationId }),
  ),
);

export const checkOutGearReservationAction = defineAction(
  reservationVerb("checked-out", ({ db, shopId }, reservationId) =>
    checkOutGearReservation(db, { shopId, reservationId }),
  ),
);

/** The close for a unit that never left the counter. */
export const releaseGearReservationAction = defineAction(
  reservationVerb("released", ({ db, shopId, personId }, reservationId) =>
    releaseGearReservation(db, { shopId, reservationId, releasedByPersonId: personId }),
  ),
);
