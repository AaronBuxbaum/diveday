"use server";

import { z } from "zod";
import { deleteGearItem, editGearItem, recordGearService, setGearItemStatus } from "@/db/gear/gear";
import { getShopById } from "@/db/shop-setup/shops";
import { allValues, checkbox, parseForm, single } from "@/features/platform/form-parse";
import {
  type ActionContext,
  defineAction,
  type InvalidForm,
  land,
  reasonNotice,
} from "@/features/platform/server-action";
import {
  GEAR_KIND_ORDER,
  GEAR_SERVICE_KINDS,
  type GearItemKind,
  type GearServiceKind,
  parseWetsuitThicknessMm,
} from "@/lib/gear/gear";
import { RENTAL_FIT_TEXT_LIMITS } from "@/lib/gear/rentals";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

// Copied, because `GEAR_KIND_ORDER` is `as const` so a gear kind with no
// fleet position is a compile error zod's `enum` wants a mutable
// non-empty tuple.
const kindValues = [...GEAR_KIND_ORDER] as [GearItemKind, ...GearItemKind[]];
const SERVICE_KINDS: [GearServiceKind, ...GearServiceKind[]] = [...GEAR_SERVICE_KINDS];

const unitIdSchema = z.object({ gearItemId: single(z.uuid()) });

/**
 * Where a refused form lands: back on the unit it was about, or the register
 * when the form did not name a real one.
 */
function unitRefusal({ path }: ActionContext, { form }: InvalidForm) {
  const unit = parseForm(unitIdSchema, form);
  return land(unit.ok ? path("gear", unit.data.gearItemId) : path("gear"), "invalid");
}

/**
 * Where a refusal from the database lands. A `not_found` goes to the register,
 * not back to the unit page — a unit that isn't there any more would render its
 * own 404 and swallow the worded notice.
 */
function refusalPath({ path }: ActionContext, gearItemId: string, reason: string) {
  return reason === "not_found" ? path("gear") : path("gear", gearItemId);
}

const unitFormSchema = unitIdSchema.extend({
  kind: single(z.enum(kindValues)),
  label: single(z.string().trim().max(80)),
  // Same cap as the register's add form, and for the same reason rather than by
  // coincidence: `keepRentalFitAction` copies this value straight into
  // `rental_fit_profiles`, so the fit forms' own bound is the one that governs
  // it (issue #1754).
  size: single(z.string().trim().max(RENTAL_FIT_TEXT_LIMITS.size)),
  serialNumber: single(z.string().trim().max(80)),
  brandModel: single(z.string().trim().max(120)),
  purchasedOn: single(z.string().trim().max(10)),
  /**
   * Only on a safety-kit unit's form, and only when the shop runs boats; absent
   * leaves the unit's hull as it was. "" is Ashore.
   */
  aboardBoatId: single(z.union([z.uuid(), z.literal("")]).optional()),
  /**
   * Only on a regulator's form: the hidden "off" posted before the box, then
   * "on" when the box is ticked. Absent leaves the unit's answer as it was.
   */
  nitroxDesignated: allValues().transform((values) =>
    values.length === 0 ? undefined : values.includes("on") ? "on" : "off",
  ),
  /**
   * Only on a wetsuit's form whole millimetres, or "" for not
   * said. Absent leaves the unit's answer as it was; a number out of range is
   * refused rather than stored as not said.
   */
  thicknessMm: single(
    z
      .string()
      .trim()
      .max(2)
      .refine((value) => value === "" || parseWetsuitThicknessMm(value) !== null)
      .optional(),
  ),
});

export const updateGearItemAction = defineAction({
  gate: "staff",
  input: unitFormSchema,
  invalid: unitRefusal,
  async run(ctx, { gearItemId, aboardBoatId, nitroxDesignated, thicknessMm, ...fields }) {
    const outcome = await editGearItem(ctx.db, {
      shopId: ctx.shopId,
      gearItemId,
      ...fields,
      aboardBoatId: aboardBoatId === undefined ? undefined : aboardBoatId || null,
      nitroxDesignated: nitroxDesignated === undefined ? undefined : nitroxDesignated === "on",
      thicknessMm: thicknessMm === undefined ? undefined : parseWetsuitThicknessMm(thicknessMm),
    });
    if (outcome.ok) return land(ctx.path("gear", gearItemId), "updated");
    // A boat that is not this shop's live hull is a stale or forged select, not
    // something the staffer can fix by retyping: the plain refusal.
    return outcome.reason === "invalid_boat"
      ? land(ctx.path("gear", gearItemId), "invalid")
      : land(refusalPath(ctx, gearItemId, outcome.reason), reasonNotice(outcome.reason));
  },
});

export const setGearItemStatusAction = defineAction({
  gate: "staff",
  input: unitIdSchema.extend({
    status: single(z.enum(["in_service", "needs_service"])),
    serviceNote: single(z.string().trim().max(300).optional()),
  }),
  invalid: unitRefusal,
  async run(ctx, { gearItemId, status, serviceNote }) {
    const outcome = await setGearItemStatus(ctx.db, {
      shopId: ctx.shopId,
      gearItemId,
      status,
      serviceNote,
    });
    return outcome.ok
      ? land(ctx.path("gear", gearItemId), "updated")
      : land(refusalPath(ctx, gearItemId, outcome.reason), reasonNotice(outcome.reason));
  },
});

export const recordGearServiceAction = defineAction({
  gate: "staff",
  input: unitIdSchema.extend({
    kind: single(z.enum(SERVICE_KINDS)),
    servicedOn: single(z.string().trim().min(1).max(10)),
    // Optional in shape as well as in meaning: the Notes section's slimmer form
    // (kind fixed to "note") never renders these fields at all.
    nextDueOn: single(z.string().trim().max(10).optional()),
    nextDueDives: single(z.string().trim().max(4).optional()),
    note: single(z.string().trim().max(500).optional()),
    returnToService: checkbox(),
  }),
  invalid: unitRefusal,
  async run(ctx, { gearItemId, nextDueOn, nextDueDives, note, ...service }) {
    const outcome = await recordGearService(ctx.db, {
      shopId: ctx.shopId,
      gearItemId,
      ...service,
      nextDueOn: nextDueOn || undefined,
      nextDueDives: nextDueDives ? Number(nextDueDives) : undefined,
      note: note || undefined,
      recordedByPersonId: ctx.personId,
    });
    return outcome.ok
      ? land(ctx.path("gear", gearItemId), "service-logged")
      : land(refusalPath(ctx, gearItemId, outcome.reason), reasonNotice(outcome.reason));
  },
});

/**
 * Delete stamps the row and hands the register's undo toast the unit's id —
 * the whole record is still there, so putting it back is a restore rather
 * than a re-typing of what the URL happened to carry.
 *
 * A unit that is still provisioned is refused, and the refusal lands back on
 * this page beside the control that asked for it: the open reservation holding
 * the unit is already rendered a card above, so the page can name it without a
 * diver's name ever riding in a query string.
 */
export const deleteGearItemAction = defineAction({
  gate: "staff",
  input: unitIdSchema,
  invalid: ({ path }) => land(path("gear"), "invalid"),
  async run({ db, shopId, personId, path }, { gearItemId }) {
    const shop = await getShopById(db, shopId);
    if (!shop) return land(path("gear", gearItemId), "invalid");
    const outcome = await deleteGearItem(db, {
      shopId,
      gearItemId,
      todayLocal: calendarDateInTimezone(nowDate(), shop.timezone),
      deletedByPersonId: personId,
    });
    if (outcome.ok) return land(path("gear"), "deleted", { extra: { undoId: outcome.deleted.id } });
    // `not_found` is the only one with no page left to land on.
    return outcome.reason === "reserved"
      ? land(path("gear", gearItemId), "unit-held")
      : land(path("gear"), "not-found");
  },
});
