"use server";

import { z } from "zod";
import { canPersonManageStaffAccounts } from "@/db/accounts/authz";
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
import { changeTripCrew } from "@/db/trips/trips";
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
 * The week the staffer was working in, as the extra `noticeUrl` merges into
 * every redirect back to the page.
 *
 * Without it every act on this page landed on *this* week: adding next
 * Saturday's shift answered "Shift saved." above a week the shift is not in,
 * and the natural recovery — adding it again — is refused with "That person
 * already has an overlapping shift." Delete had the same shape, so a staffer
 * could not see the removal they had just made.
 *
 * The value is bound by the page from its own resolved `?week=`, so it is not
 * something a submitter chooses; it is still normalised to a Monday and
 * dropped when it is not a real date, because a bound argument still arrives
 * over the wire and a value that reached the URL unchecked would page the
 * board to nowhere. `resolveWeekStart` would forgive it on the way back in —
 * this refuses to write it in the first place.
 */
function weekExtra(week: string): { week?: string } {
  return isValidCalendarDate(week) ? { [WEEK_PARAM]: weekStartOf(week) } : {};
}

async function requireStaffingManager(
  ctx: ActionContext,
  week: Record<string, string | undefined>,
): Promise<StaffSession> {
  if (!(await canPersonManageStaffAccounts(ctx.db, ctx.shopId, ctx.personId))) {
    arrive(land(ctx.path("staffing"), "not-authorized", { extra: week }));
  }
  return ctx.session;
}

/** Staff of any role; whether they may manage the roster decides whose shifts they may write. */
async function requireStaffingActor(ctx: ActionContext) {
  const canManage = await canPersonManageStaffAccounts(ctx.db, ctx.shopId, ctx.personId);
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
const crewDecisionForm = z.object({ requestId: text(), decision: text() });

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
    const deleted = await deleteStaffShift(
      ctx.db,
      session.user.shopId,
      shiftId,
      canManage ? undefined : session.user.personId,
    );
    return land(path, reasonNotice(deleted ? "shift-deleted" : "invalid"), { extra: at });
  },
});

/**
 * **Crew requests and availability, with a manager's answer** (ADR
 * 20260902-crew-requests-and-blackouts).
 *
 * A crew member can request their own assignment; the domain write checks
 * their live shop roles and refuses requests for anyone else. Availability can
 * be recorded by its subject or a roster manager, with authorization checked
 * by the domain layer. Managers answer assignment requests through the same
 * live-role boundary. Public-name consent is a separate self-only write below.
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
    const canManageRoster = await canPersonManageStaffAccounts(
      db,
      session.user.shopId,
      session.user.personId,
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
      canManageRoster: await canPersonManageStaffAccounts(
        db,
        session.user.shopId,
        session.user.personId,
      ),
    });
    return land(path, reasonNotice(outcome.ok ? "away-deleted" : outcome.reason), { extra: at });
  },
});

/**
 * A crew member asks to work one departure. **Always for themselves** — the
 * person is the session's own, never a form field, so there is nothing here for
 * a client to name somebody else with.
 */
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

/**
 * The owner answers. An approval stamps the decision and then runs the
 * **ordinary** assignment mutation, so the agency training ratio, the course
 * rules and the roll-call guard all still apply — a request is a request, never
 * a second way onto a boat (the ADR's decision 3).
 *
 * An approval whose assignment is then refused is reported as such rather than
 * as a success: the decision is recorded either way, and a shop that thinks it
 * has crewed a departure it has not is the failure worth being loud about.
 */
export const decideCrewRequestAction = defineAction({
  gate: "staff",
  bound: z.string(),
  run: async (ctx, _input, week) => {
    const formData = ctx.form;
    const at = weekExtra(week);
    const session = await requireStaffingManager(ctx, at);
    const path = ctx.path("staffing");
    const { requestId, decision } = readForm(crewDecisionForm, formData);
    if (!z.string().uuid().safeParse(requestId).success)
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
    const assigned = await changeTripCrew(
      db,
      session.user.shopId,
      outcome.tripId,
      { operation: "assign", personId: outcome.personId },
      { actorPersonId: session.user.personId, requireScheduledShift: true },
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
    // **An approval that changed nothing says so**. A real
    // assignment can move a session's capacity by not one seat (an intro session,
    // or an entry-level one past its per-instructor ceiling), and the
    // plain "Approved, and they're on the crew" was the last thing the queue said
    // about it — at 06:40 on a Saturday nobody re-reads the chip afterwards. Why
    // the boat is asked here rather than the requester's roles inferred from is
    // `tripRatioGapNeedsInstructor`'s own doc (src/db/crew-and-boats/crew-requests.ts); this
    // call site only turns its answer into the notice.
    const stillNeedsInstructor = await tripRatioGapNeedsInstructor(
      db,
      session.user.shopId,
      outcome.tripId,
    );
    return land(
      path,
      reasonNotice(stillNeedsInstructor ? "request-approved-ratio-open" : "request-approved"),
      { extra: at },
    );
  },
});
