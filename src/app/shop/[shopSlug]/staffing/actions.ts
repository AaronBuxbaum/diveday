"use server";

import { z } from "zod";
import { canPerson } from "@/db/accounts/authz";
import { flushUrgentCrewNotices, recordCrewNotices } from "@/db/crew-and-boats/crew-notices";
import {
  decideCrewAssignmentRequest,
  decideCrewAvailabilityBlock,
  deleteCrewAvailabilityBlock,
  recordCrewAvailabilityBlock,
  requestCrewAssignment,
  tripRatioGapNeedsInstructor,
} from "@/db/crew-and-boats/crew-requests";
import { getShopById } from "@/db/shop-setup/shops";
import { changeTripCrew, swapTripCrew } from "@/db/trips/trips";
import { createStaffShift, deleteStaffShift } from "@/features/crew-and-boats/staffing";
import { readForm, text } from "@/features/platform/form-parse";
import {
  type ActionContext,
  arrive,
  defineAction,
  land,
  reasonNotice,
  type StaffSession,
} from "@/features/platform/server-action";
import { WEEK_PARAM, weekStartOf } from "@/lib/crew-and-boats/week-board";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import { parseWallTime, wallTimeToUtc } from "@/lib/time/zoned";

const shiftSchema = z.object({
  personId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  endTime: z.string().regex(/^\d{2}:\d{2}$/),
  note: z.string().trim().max(120),
});

/**
 * The week the staffer was working in, as the extra `noticeUrl` merges into every redirect back to
 * the page. A value that is not a real date is dropped here rather than left for `resolveWeekStart`
 * to forgive on the way back in.
 */
function weekExtra(week: string): { week?: string } {
  return isValidCalendarDate(week) ? { [WEEK_PARAM]: weekStartOf(week) } : {};
}

async function requireStaffingManager(
  ctx: ActionContext,
  week: Record<string, string | undefined>,
): Promise<StaffSession> {
  if (!(await canPerson(ctx.db, ctx.shopId, ctx.personId, "manageStaffAccounts"))) {
    arrive(land(ctx.path("staffing"), "not-authorized", { extra: week }));
  }
  return ctx.session;
}

/** Staff of any role; whether they may manage the roster decides whose shifts they may write. */
async function requireStaffingActor(ctx: ActionContext) {
  const canManage = await canPerson(ctx.db, ctx.shopId, ctx.personId, "manageStaffAccounts");
  return { session: ctx.session, canManage };
}

export const createShiftAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, week) => {
    const formData = ctx.form;
    const at = { ...weekExtra(week), view: "plan" };
    // Anyone on the team adds their own shift; adding one for somebody else is the manager's.
    const { session, canManage } = await requireStaffingActor(ctx);
    const path = ctx.path("staffing");
    const parsed = shiftSchema.safeParse(Object.fromEntries(formData));
    const shop = await getShopById(ctx.db, session.user.shopId);
    if (!parsed.success || !shop) return land(path, reasonNotice("invalid"), { extra: at });
    if (!canManage && parsed.data.personId !== session.user.personId) {
      return land(path, reasonNotice("not-authorized"), { extra: at });
    }
    const starts = parseWallTime(parsed.data.date, parsed.data.startTime);
    const ends = parseWallTime(parsed.data.date, parsed.data.endTime);
    if (!starts || !ends) return land(path, reasonNotice("invalid"), { extra: at });
    const result = await createStaffShift(ctx.db, {
      shopId: session.user.shopId,
      personId: parsed.data.personId,
      startsAt: wallTimeToUtc(starts, shop.timezone),
      endsAt: wallTimeToUtc(ends, shop.timezone),
      note: parsed.data.note,
      createdByPersonId: session.user.personId,
    });
    // `result.reason` is a domain code in the domain's own casing (`staff_not_found`);
    // `noticeUrl` encodes it and normalises it to the one spelling the page's
    // notice map holds, so it is no longer interpolated raw.
    const notice = result.ok ? "shift-saved" : result.reason;
    return land(path, reasonNotice(notice), { extra: at });
  },
});

const shiftIdForm = z.object({ shiftId: text() });
const blockIdForm = z.object({ blockId: text() });
const tripIdForm = z.object({ tripId: text() });
const crewDecisionForm = z.object({
  requestId: text(),
  decision: text(),
  coverPersonId: text(),
});

export const deleteShiftAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, week) => {
    const formData = ctx.form;
    // A Remove on the Shifts tab lands back on it; one on the week stays on the week.
    const at = { ...weekExtra(week), ...(formData.get("view") === "plan" ? { view: "plan" } : {}) };
    const { session, canManage } = await requireStaffingActor(ctx);
    const path = ctx.path("staffing");
    const { shiftId } = readForm(shiftIdForm, formData);
    if (!z.string().uuid().safeParse(shiftId).success)
      return land(path, reasonNotice("invalid"), { extra: at });
    const deleted = await deleteStaffShift(ctx.db, {
      shopId: session.user.shopId,
      shiftId,
      onlyPersonId: canManage ? undefined : session.user.personId,
    });
    return land(path, reasonNotice(deleted ? "shift-deleted" : "invalid"), { extra: at });
  },
});

/**
 * **Crew requests and availability, with a manager's answer** (ADR
 * 20260902-crew-requests-and-blackouts). Public-name consent is a separate self-only write below.
 */
const awaySchema = z.object({
  personId: z.string().uuid(),
  startsOn: z.string().refine(isValidCalendarDate),
  endsOn: z.string().refine(isValidCalendarDate),
  note: z.string().trim().max(120),
});

export const saveAwayAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, week) => {
    const formData = ctx.form;
    const at = { ...weekExtra(week), view: "plan" };
    const { session } = ctx;
    const path = ctx.path("staffing");
    const parsed = awaySchema.safeParse(Object.fromEntries(formData));
    if (!parsed.success) return land(path, reasonNotice("invalid"), { extra: at });
    const db = ctx.db;
    const canManageRoster = await canPerson(
      db,
      session.user.shopId,
      session.user.personId,
      "manageStaffAccounts",
    );
    const shop = await getShopById(db, session.user.shopId);
    const approvalRequired = shop?.timeOffApprovalEnabled ?? false;
    const outcome = await recordCrewAvailabilityBlock(db, {
      shopId: session.user.shopId,
      personId: parsed.data.personId,
      actorPersonId: session.user.personId,
      canManageRoster,
      startsOn: parsed.data.startsOn,
      endsOn: parsed.data.endsOn,
      note: parsed.data.note,
      approvalRequired,
    });
    // A held ask says it is waiting; an owner's own days, or a shop that asks nobody, just save.
    const saved = approvalRequired && !canManageRoster ? "away-requested" : "away-saved";
    return land(path, reasonNotice(outcome.ok ? saved : outcome.reason), { extra: at });
  },
});

const awayDecisionForm = z.object({ blockId: text(), decision: text(), reason: text() });

/** The owner's answer to a crew member's days off, with an optional reason the asker reads. */
export const decideAwayAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, week) => {
    const formData = ctx.form;
    const at = { ...weekExtra(week), view: "plan" };
    const session = await requireStaffingManager(ctx, at);
    const path = ctx.path("staffing");
    const { blockId, decision, reason } = readForm(awayDecisionForm, formData);
    if (!z.string().uuid().safeParse(blockId).success)
      return land(path, reasonNotice("invalid"), { extra: at });
    if (decision !== "approved" && decision !== "declined") {
      return land(path, reasonNotice("invalid"), { extra: at });
    }
    const outcome = await decideCrewAvailabilityBlock(ctx.db, {
      shopId: session.user.shopId,
      blockId,
      decision,
      reason: reason.slice(0, 200),
      decidedByPersonId: session.user.personId,
      canManageRoster: true,
    });
    const done = decision === "approved" ? "away-approved" : "away-declined";
    return land(path, reasonNotice(outcome.ok ? done : outcome.reason), { extra: at });
  },
});

export const deleteAwayAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, week) => {
    const formData = ctx.form;
    const at = { ...weekExtra(week), view: "plan" };
    const { session } = ctx;
    const path = ctx.path("staffing");
    const { blockId } = readForm(blockIdForm, formData);
    if (!z.string().uuid().safeParse(blockId).success)
      return land(path, reasonNotice("invalid"), { extra: at });
    const db = ctx.db;
    const outcome = await deleteCrewAvailabilityBlock(db, {
      shopId: session.user.shopId,
      blockId,
      actorPersonId: session.user.personId,
      canManageRoster: await canPerson(
        db,
        session.user.shopId,
        session.user.personId,
        "manageStaffAccounts",
      ),
    });
    return land(path, reasonNotice(outcome.ok ? "away-deleted" : outcome.reason), { extra: at });
  },
});

/** A crew member asks to work one departure. */
export const requestCrewAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, week) => {
    const formData = ctx.form;
    const at = weekExtra(week);
    const { session } = ctx;
    const path = ctx.path("staffing");
    const { tripId } = readForm(tripIdForm, formData);
    if (!z.string().uuid().safeParse(tripId).success)
      return land(path, reasonNotice("invalid"), { extra: at });
    const outcome = await requestCrewAssignment(ctx.db, {
      shopId: session.user.shopId,
      tripId,
      personId: session.user.personId,
      actorPersonId: session.user.personId,
    });
    return land(path, reasonNotice(outcome.ok ? "request-sent" : outcome.reason), { extra: at });
  },
});

/** The owner answers. */
export const decideCrewRequestAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, week) => {
    const formData = ctx.form;
    const at = weekExtra(week);
    const session = await requireStaffingManager(ctx, at);
    const path = ctx.path("staffing");
    const { requestId, decision, coverPersonId } = readForm(crewDecisionForm, formData);
    const uuid = z.string().uuid();
    if (
      !uuid.safeParse(requestId).success ||
      (coverPersonId && !uuid.safeParse(coverPersonId).success)
    )
      return land(path, reasonNotice("invalid"), { extra: at });
    if (decision !== "approved" && decision !== "declined") {
      return land(path, reasonNotice("invalid"), { extra: at });
    }
    const db = ctx.db;
    const outcome = await decideCrewAssignmentRequest(db, {
      shopId: session.user.shopId,
      requestId,
      decision,
      decidedByPersonId: session.user.personId,
      canManageRoster: true,
    });
    if (!outcome.ok) {
      return land(path, reasonNotice(outcome.reason), { extra: at });
    }
    if (decision === "declined") {
      await flushUrgentCrewNotices(db, { shopId: session.user.shopId, tripIds: [outcome.tripId] });
      return land(path, reasonNotice("request-declined"), { extra: at });
    }
    const options = { actorPersonId: session.user.personId, requireScheduledShift: true };
    const { tripId, personId } = outcome;
    const swap = coverPersonId
      ? await swapTripCrew(
          db,
          session.user.shopId,
          { tripId, onPersonId: personId, offPersonId: coverPersonId },
          options,
        )
      : null;
    const assigned = swap
      ? swap.ok
      : await changeTripCrew(
          db,
          session.user.shopId,
          tripId,
          { operation: "assign", personId },
          options,
        );
    if (!assigned) {
      // The asker was approved and is still not aboard: they hear that, not the
      // approval (ADR 20261009-crew-hear-about-their-boats).
      await recordCrewNotices(db, [
        {
          shopId: session.user.shopId,
          tripId: outcome.tripId,
          personId: outcome.personId,
          change: "request_refused",
          actorPersonId: session.user.personId,
        },
      ]);
      await flushUrgentCrewNotices(db, { shopId: session.user.shopId, tripIds: [outcome.tripId] });
      return land(path, reasonNotice("request-approved-not-assigned"), { extra: at });
    }
    // **An approval that changed nothing says so**. A real assignment can move a session's capacity
    // by not one seat (an intro session, or an entry-level one past its per-instructor ceiling),
    // and at 06:40 on a Saturday nobody re-reads the chip after "Approved".
    const stillNeedsInstructor = await tripRatioGapNeedsInstructor(
      db,
      session.user.shopId,
      outcome.tripId,
    );
    return land(
      path,
      reasonNotice(
        stillNeedsInstructor
          ? "request-approved-ratio-open"
          : swap?.ok && swap.tookPlace
            ? "request-swapped"
            : "request-approved",
      ),
      { extra: at },
    );
  },
});
