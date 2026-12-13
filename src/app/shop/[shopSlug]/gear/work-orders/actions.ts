"use server";

import { z } from "zod";
import {
  addWorkOrderLine,
  deleteWorkOrderLine,
  editWorkOrderLine,
} from "@/features/gear/work-order-lines";
import { recordWorkOrderWork, type WorkOrderCareInput } from "@/features/gear/work-order-work-done";
import {
  addCustomerGearItem,
  createWorkOrder,
  deleteCustomerGearItem,
  deleteWorkOrder,
  recordWorkOrder,
  restoreWorkOrder,
  setWorkOrderStatus,
} from "@/features/gear/work-orders";
import { allValues, single } from "@/features/platform/form-parse";
import {
  type ActionContext,
  defineAction,
  land,
  reasonNotice,
} from "@/features/platform/server-action";
import {
  GEAR_KIND_ORDER,
  GEAR_SERVICE_KINDS,
  type GearItemKind,
  type GearServiceKind,
} from "@/lib/gear/gear";
import {
  isWorkOrderOutcome,
  isWorkOrderStatus,
  parseWorkOrderQuantity,
  WORK_ORDER_TEXT_LIMITS,
  type WorkOrderStatus,
} from "@/lib/gear/work-orders";
import { currencyFractionDigits, majorToMinor, maxPriceMinor } from "@/lib/money/money";
import { ADD_ONE, addPanelHref } from "@/lib/platform/add-panel";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { announceReady } from "./_lib/announce-ready";
import { BENCH_GATE } from "./bench-gate";

/**
 * Every write the bench makes (ADR 20261008-gear-work-orders).
 *
 * Ungated by role like the rest of gear: handing equipment over the counter
 * and working it are day jobs, and a technician is staff
 * (H-20260724-initial-gear-policy-sizing). Tenancy is the session's shop in
 * every call — never a slug, never a form field — so a stale tab cannot move
 * another shop's ticket.
 */

// Copied because `GEAR_KIND_ORDER` is `as const`, which is what makes a gear
// kind with no position a compile error; zod wants a mutable
// tuple.
const kindValues = [...GEAR_KIND_ORDER] as [GearItemKind, ...GearItemKind[]];

/** The bench's pages, under the session's shop. */
function bench({ path }: ActionContext) {
  return {
    board: path("gear", "work-orders"),
    order: (workOrderId: string) => path("gear", "work-orders", workOrderId),
    diver: (personId: string) => path("divers", personId),
  };
}

/** A malformed post lands on the board. */
function onBoard(ctx: ActionContext) {
  return land(bench(ctx).board, "invalid");
}

const pieceSchema = z.object({
  personId: single(z.uuid()),
  kind: single(z.enum(kindValues)),
  brandModel: single(z.string().trim().max(WORK_ORDER_TEXT_LIMITS.brandModel)),
  serialNumber: single(z.string().trim().max(WORK_ORDER_TEXT_LIMITS.serialNumber)),
  note: single(z.string().trim().max(WORK_ORDER_TEXT_LIMITS.itemNote)),
  /** Where to land afterwards: the bench's add panel, or the diver's record. */
  returnTo: single(z.enum(["add", "diver"]).optional()),
});

/** Record a piece of a diver's own gear, from the bench's add panel or their record. */
export const addCustomerGearItemAction = defineAction({
  gate: [BENCH_GATE],
  input: pieceSchema,
  invalid: onBoard,
  async run(ctx, { returnTo, ...input }) {
    const { board, diver } = bench(ctx);
    const back =
      returnTo === "diver"
        ? diver(input.personId)
        : addPanelHref(board, ADD_ONE, { personId: input.personId });
    const outcome = await addCustomerGearItem(ctx.db, { shopId: ctx.shopId, ...input });
    return outcome.ok ? land(back, "piece-added") : land(back, reasonNotice(outcome.reason));
  },
});

const pieceActionSchema = z.object({
  customerGearItemId: single(z.uuid()),
  personId: single(z.uuid()),
});

/** Take a piece off a diver's record — soft, and refused while it is on an open ticket. */
export const deleteCustomerGearItemAction = defineAction({
  gate: [BENCH_GATE],
  input: pieceActionSchema,
  invalid: onBoard,
  async run(ctx, { customerGearItemId, personId }) {
    const back = bench(ctx).diver(personId);
    const outcome = await deleteCustomerGearItem(ctx.db, {
      shopId: ctx.shopId,
      customerGearItemId,
      deletedByPersonId: ctx.personId,
    });
    return outcome.ok
      ? land(back, "piece-deleted", { extra: { undoPieceId: customerGearItemId } })
      : land(back, reasonNotice(outcome.reason));
  },
});

const newOrderSchema = z.object({
  personId: single(z.uuid().optional()),
  gearItemId: single(z.uuid().optional()),
  customerGearItemIds: allValues().pipe(z.array(z.uuid())),
  reportedProblem: single(z.string().trim().max(WORK_ORDER_TEXT_LIMITS.reportedProblem)),
  promisedOn: single(z.string().trim().max(10)),
  technicianPersonId: single(z.union([z.uuid(), z.literal("")])),
});

/**
 * The bench's add panel, open on the subject the staffer already chose, so a
 * refusal does not send them back to pick the customer or the unit again.
 * Only an id that parses rides along.
 */
function newOrderPath(board: string, subject: { personId?: unknown; gearItemId?: unknown }) {
  const personId = z.uuid().safeParse(subject.personId);
  if (personId.success) return addPanelHref(board, ADD_ONE, { personId: personId.data });
  const unitId = z.uuid().safeParse(subject.gearItemId);
  if (unitId.success) return addPanelHref(board, ADD_ONE, { unitId: unitId.data });
  return addPanelHref(board);
}

/** Open a ticket. The one door that creates one. */
export const createWorkOrderAction = defineAction({
  gate: [BENCH_GATE],
  input: newOrderSchema,
  // Named for its box where one is to blame, and back on the same subject, so
  // the refusal lands beside the field with the paragraph still typed.
  invalid: (ctx, { fields, form }) =>
    land(
      newOrderPath(bench(ctx).board, {
        personId: form.get("personId"),
        gearItemId: form.get("gearItemId"),
      }),
      fields[0] === "promisedOn"
        ? "invalid-date"
        : fields[0] === "technicianPersonId"
          ? "unknown-technician"
          : "invalid",
    ),
  async run(ctx, input) {
    const { board, order } = bench(ctx);
    const outcome = await createWorkOrder(ctx.db, {
      shopId: ctx.shopId,
      personId: input.personId,
      gearItemId: input.gearItemId,
      customerGearItemIds: input.customerGearItemIds,
      reportedProblem: input.reportedProblem,
      promisedOn: input.promisedOn,
      technicianPersonId: input.technicianPersonId || undefined,
      actorPersonId: ctx.personId,
    });
    if (!outcome.ok) {
      // The refusal belongs beside the form that earned it, with the subject
      // still chosen — a staffer who typed a paragraph into "what the customer
      // reports" should not get an empty form back.
      return land(newOrderPath(board, input), reasonNotice(outcome.reason));
    }
    return land(order(outcome.workOrder.id), "opened");
  },
});

const orderActionSchema = z.object({ workOrderId: single(z.uuid()) });

/**
 * Move a ticket. Only that: no move, pickup included, writes a service clock
 * or touches a unit's register status; the Work done record does that.
 */
export const setWorkOrderStatusAction = defineAction({
  gate: [BENCH_GATE],
  input: orderActionSchema.extend({
    status: single(z.string().refine(isWorkOrderStatus)),
  }),
  invalid: onBoard,
  async run(ctx, { workOrderId, status }) {
    const landing = bench(ctx).order(workOrderId);
    const outcome = await setWorkOrderStatus(ctx.db, {
      shopId: ctx.shopId,
      workOrderId,
      status: status as WorkOrderStatus,
      actorPersonId: ctx.personId,
    });
    // The customer hears it is ready, once per move (ADR 20261008-work-order-follow-up).
    if (outcome.ok && outcome.workOrder.status === "ready") {
      await announceReady(ctx.db, { shopId: ctx.shopId, workOrderId: outcome.workOrder.id });
    }
    return outcome.ok ? land(landing, "moved") : land(landing, reasonNotice(outcome.reason));
  },
});

/**
 * The ticket's record, one form and one Save: what came in, the day promised,
 * who has it, the bench notes and what the customer is told.
 */
export const saveWorkOrderAction = defineAction({
  gate: [BENCH_GATE],
  input: orderActionSchema.extend({
    reportedProblem: single(z.string().trim().max(WORK_ORDER_TEXT_LIMITS.reportedProblem)),
    promisedOn: single(z.string().trim().max(10)),
    technicianPersonId: single(z.union([z.uuid(), z.literal("")])),
    technicianNotes: single(z.string().trim().max(WORK_ORDER_TEXT_LIMITS.technicianNotes)),
    workPerformed: single(z.string().trim().max(WORK_ORDER_TEXT_LIMITS.workPerformed)),
  }),
  invalid: onBoard,
  async run(ctx, input) {
    const landing = bench(ctx).order(input.workOrderId);
    const outcome = await recordWorkOrder(ctx.db, {
      shopId: ctx.shopId,
      workOrderId: input.workOrderId,
      reportedProblem: input.reportedProblem,
      promisedOn: input.promisedOn,
      technicianPersonId: input.technicianPersonId || null,
      technicianNotes: input.technicianNotes,
      workPerformed: input.workPerformed,
      actorPersonId: ctx.personId,
    });
    return outcome.ok ? land(landing, "saved") : land(landing, reasonNotice(outcome.reason));
  },
});

// The register's care kinds, as its own unit page parses them.
const careKindValues: [GearServiceKind, ...GearServiceKind[]] = [...GEAR_SERVICE_KINDS];

/** One row of the Work done form, as the form posts it (`care.<n>.<field>`). */
const careRowSchema = z.object({
  /** Empty when the technician left the check unrecorded; the row is then skipped. */
  result: z.enum(["", "passed", "failed"]),
  kind: z.enum(careKindValues),
  customerGearItemId: z.union([z.uuid(), z.literal("")]).optional(),
  nextDueOn: z.string().trim().max(10).optional(),
  nextDueDives: z.string().trim().max(6).optional(),
});

/**
 * The rows of the Work done form, grouped by their index. The form is a fixed
 * grid of checks per piece, so a row is only recorded once the technician has
 * said passed or failed on it.
 */
function careRowsFrom(fields: Record<string, unknown>): Record<string, Record<string, string>> {
  const rows: Record<string, Record<string, string>> = {};
  for (const [name, value] of Object.entries(fields)) {
    const match = /^care\.(\d{1,3})\.([a-zA-Z]+)$/.exec(name);
    if (!match || typeof value !== "string") continue;
    const index = match[1] as string;
    const field = match[2] as string;
    rows[index] ??= {};
    rows[index][field] = value;
  }
  return rows;
}

/**
 * **The Work done record**: how the job ended and the checks behind it. The
 * only act on a ticket that ever writes a clock, and only with the values the
 * technician confirmed on this form.
 */
export const recordWorkOrderWorkAction = defineAction({
  gate: [BENCH_GATE],
  // The grid's `care.<n>.<field>` rows ride on the catch-all, each read as
  // `FormData.get` read it, and are parsed row by row below.
  input: z
    .object({
      workOrderId: single(z.uuid()),
      outcome: single(z.string(), ""),
      outcomeNote: single(z.string().trim().max(WORK_ORDER_TEXT_LIMITS.outcomeNote), ""),
      performedOn: single(z.string().trim().max(10), ""),
    })
    .catchall(z.unknown().transform((value) => (Array.isArray(value) ? value.at(-1) : value))),
  invalid: onBoard,
  async run(ctx, input) {
    const landing = bench(ctx).order(input.workOrderId);
    const outcome = input.outcome;
    if (!isWorkOrderOutcome(outcome)) return land(landing, "no-outcome");

    const care: WorkOrderCareInput[] = [];
    // Checks only count toward a job that was done; a declined or condemned job
    // records no care, whatever the grid still holds.
    if (outcome === "done") {
      for (const raw of Object.values(careRowsFrom(input))) {
        const row = careRowSchema.safeParse(raw);
        if (!row.success) return land(landing, "invalid-care");
        if (row.data.result === "") continue;
        const passed = row.data.result === "passed";
        const dives = row.data.nextDueDives ?? "";
        if (dives !== "" && !/^\d{1,5}$/.test(dives)) return land(landing, "invalid-dives");
        care.push({
          customerGearItemId: row.data.customerGearItemId || null,
          kind: row.data.kind,
          passed,
          performedOn: input.performedOn,
          // A failed check carries no next date, whatever was prefilled beside it.
          nextDueOn: passed ? row.data.nextDueOn || undefined : undefined,
          nextDueDives: passed && dives !== "" ? Number(dives) : undefined,
        });
      }
    }

    // The shop's own calendar day, which "not in the future" is measured in.
    const shop = await ctx.shop();
    const recorded = await recordWorkOrderWork(ctx.db, {
      shopId: ctx.shopId,
      workOrderId: input.workOrderId,
      outcome,
      outcomeNote: input.outcomeNote,
      care,
      todayLocal: calendarDateInTimezone(nowDate(), shop.timezone),
      actorPersonId: ctx.personId,
    });
    return recorded.ok
      ? land(landing, "work-recorded")
      : land(landing, reasonNotice(recorded.reason));
  },
});

const lineFields = {
  workOrderId: single(z.uuid()),
  kind: single(z.enum(["part", "labor"])),
  description: single(z.string().trim().max(WORK_ORDER_TEXT_LIMITS.lineDescription)),
  quantity: single(z.string().trim().max(10)),
  unitAmount: single(z.string().trim().max(12)),
};

/**
 * A typed price in the shop's own currency, as minor units.
 *
 * The currency comes off the shop, never off the form, and the conversion goes
 * through `majorToMinor`, never a literal 100: a ¥3,000 o-ring kit is 3000 yen
 * and not 300,000 (ADR 20260731-shop-currency). A zero-decimal currency's box
 * therefore takes a whole number and refuses a fraction.
 */
function parseAmountMinorUnits(value: string, currency: string): number | null {
  const trimmed = value.trim();
  const digits = currencyFractionDigits(currency);
  const pattern = digits > 0 ? new RegExp(`^\\d{1,8}(\\.\\d{1,${digits}})?$`) : /^\d{1,8}$/;
  if (!pattern.test(trimmed)) return null;
  const minorUnits = majorToMinor(Number(trimmed), currency);
  return minorUnits > maxPriceMinor(currency) ? null : minorUnits;
}

export const addWorkOrderLineAction = defineAction({
  gate: [BENCH_GATE],
  input: z.object(lineFields),
  invalid: onBoard,
  async run(ctx, input) {
    const landing = bench(ctx).order(input.workOrderId);
    const form = { form: "line-add" };
    const quantityHundredths = parseWorkOrderQuantity(input.quantity);
    if (quantityHundredths === null) return land(landing, "invalid-quantity", { extra: form });
    const shop = await ctx.shop();
    const unitAmountCents = parseAmountMinorUnits(input.unitAmount, shop.currency);
    if (unitAmountCents === null) return land(landing, "invalid-amount", { extra: form });

    const outcome = await addWorkOrderLine(ctx.db, {
      shopId: ctx.shopId,
      workOrderId: input.workOrderId,
      kind: input.kind,
      description: input.description,
      quantityHundredths,
      unitAmountCents,
    });
    if (outcome.ok) return land(landing, "line-added");
    return land(landing, reasonNotice(outcome.reason), {
      extra: outcome.reason === "empty_description" ? form : undefined,
    });
  },
});

export const updateWorkOrderLineAction = defineAction({
  gate: [BENCH_GATE],
  input: z.object({ ...lineFields, workOrderLineId: single(z.uuid()) }),
  invalid: onBoard,
  async run(ctx, input) {
    const landing = bench(ctx).order(input.workOrderId);
    const form = { form: "line-edit", line: input.workOrderLineId };
    const quantityHundredths = parseWorkOrderQuantity(input.quantity);
    if (quantityHundredths === null) return land(landing, "invalid-quantity", { extra: form });
    const shop = await ctx.shop();
    const unitAmountCents = parseAmountMinorUnits(input.unitAmount, shop.currency);
    if (unitAmountCents === null) return land(landing, "invalid-amount", { extra: form });

    const outcome = await editWorkOrderLine(ctx.db, {
      shopId: ctx.shopId,
      workOrderLineId: input.workOrderLineId,
      kind: input.kind,
      description: input.description,
      quantityHundredths,
      unitAmountCents,
    });
    if (outcome.ok) return land(landing, "line-saved", { extra: form });
    return land(landing, reasonNotice(outcome.reason), {
      extra: outcome.reason === "empty_description" ? form : undefined,
    });
  },
});

export const deleteWorkOrderLineAction = defineAction({
  gate: [BENCH_GATE],
  input: orderActionSchema.extend({ workOrderLineId: single(z.uuid()) }),
  invalid: onBoard,
  async run(ctx, { workOrderId, workOrderLineId }) {
    const landing = bench(ctx).order(workOrderId);
    const outcome = await deleteWorkOrderLine(ctx.db, { shopId: ctx.shopId, workOrderLineId });
    return outcome.ok ? land(landing, "line-deleted") : land(landing, reasonNotice(outcome.reason));
  },
});

/** Delete a ticket raised in error. The board's Deleted view is the way back. */
export const deleteWorkOrderAction = defineAction({
  gate: [BENCH_GATE],
  input: orderActionSchema,
  invalid: onBoard,
  async run(ctx, { workOrderId }) {
    const { board } = bench(ctx);
    const outcome = await deleteWorkOrder(ctx.db, {
      shopId: ctx.shopId,
      workOrderId,
      deletedByPersonId: ctx.personId,
    });
    return outcome.ok
      ? land(board, "deleted", { extra: { undoId: workOrderId } })
      : land(board, reasonNotice(outcome.reason));
  },
});

export const restoreWorkOrderAction = defineAction({
  gate: [BENCH_GATE],
  input: orderActionSchema,
  invalid: onBoard,
  async run(ctx, { workOrderId }) {
    const { board, order } = bench(ctx);
    const outcome = await restoreWorkOrder(ctx.db, { shopId: ctx.shopId, workOrderId });
    return outcome.ok
      ? land(order(workOrderId), "restored")
      : land(board, reasonNotice(outcome.reason));
  },
});
