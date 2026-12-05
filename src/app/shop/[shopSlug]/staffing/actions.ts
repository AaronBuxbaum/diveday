"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { canPersonManageStaffAccounts } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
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
import { requireStaffSession } from "@/features/accounts/session";
import { createStaffShift, deleteStaffShift } from "@/features/crew-and-boats/staffing";
import { readForm, text } from "@/features/platform/form-parse";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import { WEEK_PARAM, weekStartOf } from "@/lib/crew-and-boats/week-board";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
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

async function requireStaffingManager(week: Record<string, string | undefined>) {
  const session = await requireStaffSession();
  const allowed = await canPersonManageStaffAccounts(
    await getDb(),
    session.user.shopId,
    session.user.personId,
  );
  if (!allowed) {
    redirect(noticeUrl(shopPath(session.user.shopSlug, "staffing"), "not-authorized", week));
  }
  return session;
}

/** Staff of any role; whether they may manage the roster decides whose shifts they may write. */
async function requireStaffingActor() {
  const session = await requireStaffSession();
  const canManage = await canPersonManageStaffAccounts(
    await getDb(),
    session.user.shopId,
    session.user.personId,
  );
  return { session, canManage };
}

export async function createShiftAction(week: string, formData: FormData) {
  const at = { ...weekExtra(week), view: "plan" };
  // Anyone on the team adds their own shift; adding one for somebody else is the manager's.
  const { session, canManage } = await requireStaffingActor();
  const path = shopPath(session.user.shopSlug, "staffing");
  const parsed = shiftSchema.safeParse(Object.fromEntries(formData));
  const shop = await getShopById(await getDb(), session.user.shopId);
  if (!parsed.success || !shop) redirect(noticeUrl(path, "invalid", at));
  if (!canManage && parsed.data.personId !== session.user.personId) {
    redirect(noticeUrl(path, "not-authorized", at));
  }
  const starts = parseWallTime(parsed.data.date, parsed.data.startTime);
  const ends = parseWallTime(parsed.data.date, parsed.data.endTime);
  if (!starts || !ends) redirect(noticeUrl(path, "invalid", at));
  const result = await createStaffShift(await getDb(), {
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
  revalidateAndRedirect(path, noticeUrl(path, notice, at));
}

const shiftIdForm = z.object({ shiftId: text() });
const blockIdForm = z.object({ blockId: text() });
const tripIdForm = z.object({ tripId: text() });
const crewDecisionForm = z.object({ requestId: text(), decision: text() });

export async function deleteShiftAction(week: string, formData: FormData) {
  // A Remove on the Shifts tab lands back on it; one on the week stays on the week.
  const at = { ...weekExtra(week), ...(formData.get("view") === "plan" ? { view: "plan" } : {}) };
  const { session, canManage } = await requireStaffingActor();
  const path = shopPath(session.user.shopSlug, "staffing");
  const { shiftId } = readForm(shiftIdForm, formData);
  if (!z.string().uuid().safeParse(shiftId).success) redirect(noticeUrl(path, "invalid", at));
  const deleted = await deleteStaffShift(
    await getDb(),
    session.user.shopId,
    shiftId,
    canManage ? undefined : session.user.personId,
  );
  revalidateAndRedirect(path, noticeUrl(path, deleted ? "shift-deleted" : "invalid", at));
}

/**
 * **Crew requests and availability, with a manager's answer** (issue #1235,
 * ADR 20260902-crew-requests-and-blackouts).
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

export async function saveAwayAction(week: string, formData: FormData) {
  const at = { ...weekExtra(week), view: "plan" };
  const session = await requireStaffSession();
  const path = shopPath(session.user.shopSlug, "staffing");
  const parsed = awaySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect(noticeUrl(path, "invalid", at));
  const db = await getDb();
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
  revalidateAndRedirect(path, noticeUrl(path, outcome.ok ? saved : outcome.reason, at));
}

const awayDecisionForm = z.object({ blockId: text(), decision: text(), reason: text() });

/** The owner's answer to a crew member's days off, with an optional reason the asker reads. */
export async function decideAwayAction(week: string, formData: FormData) {
  const at = { ...weekExtra(week), view: "plan" };
  const session = await requireStaffingManager(at);
  const path = shopPath(session.user.shopSlug, "staffing");
  const { blockId, decision, reason } = readForm(awayDecisionForm, formData);
  if (!z.string().uuid().safeParse(blockId).success) redirect(noticeUrl(path, "invalid", at));
  if (decision !== "approved" && decision !== "declined") {
    redirect(noticeUrl(path, "invalid", at));
  }
  const outcome = await decideCrewAvailabilityBlock(await getDb(), {
    shopId: session.user.shopId,
    blockId,
    decision,
    reason: reason.slice(0, 200),
    decidedByPersonId: session.user.personId,
    canManageRoster: true,
  });
  const done = decision === "approved" ? "away-approved" : "away-declined";
  revalidateAndRedirect(path, noticeUrl(path, outcome.ok ? done : outcome.reason, at));
}

export async function deleteAwayAction(week: string, formData: FormData) {
  const at = { ...weekExtra(week), view: "plan" };
  const session = await requireStaffSession();
  const path = shopPath(session.user.shopSlug, "staffing");
  const { blockId } = readForm(blockIdForm, formData);
  if (!z.string().uuid().safeParse(blockId).success) redirect(noticeUrl(path, "invalid", at));
  const db = await getDb();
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
  revalidateAndRedirect(path, noticeUrl(path, outcome.ok ? "away-deleted" : outcome.reason, at));
}

/**
 * A crew member asks to work one departure. **Always for themselves** — the
 * person is the session's own, never a form field, so there is nothing here for
 * a client to name somebody else with.
 */
export async function requestCrewAction(week: string, formData: FormData) {
  const at = weekExtra(week);
  const session = await requireStaffSession();
  const path = shopPath(session.user.shopSlug, "staffing");
  const { tripId } = readForm(tripIdForm, formData);
  if (!z.string().uuid().safeParse(tripId).success) redirect(noticeUrl(path, "invalid", at));
  const outcome = await requestCrewAssignment(await getDb(), {
    shopId: session.user.shopId,
    tripId,
    personId: session.user.personId,
    actorPersonId: session.user.personId,
  });
  revalidateAndRedirect(path, noticeUrl(path, outcome.ok ? "request-sent" : outcome.reason, at));
}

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
export async function decideCrewRequestAction(week: string, formData: FormData) {
  const at = weekExtra(week);
  const session = await requireStaffingManager(at);
  const path = shopPath(session.user.shopSlug, "staffing");
  const { requestId, decision } = readForm(crewDecisionForm, formData);
  if (!z.string().uuid().safeParse(requestId).success) redirect(noticeUrl(path, "invalid", at));
  if (decision !== "approved" && decision !== "declined") {
    redirect(noticeUrl(path, "invalid", at));
  }
  const db = await getDb();
  const outcome = await decideCrewAssignmentRequest(db, {
    shopId: session.user.shopId,
    requestId,
    decision,
    decidedByPersonId: session.user.personId,
    canManageRoster: true,
  });
  if (!outcome.ok) {
    revalidateAndRedirect(path, noticeUrl(path, outcome.reason, at));
    return;
  }
  if (decision === "declined") {
    await flushUrgentCrewNotices(db, { shopId: session.user.shopId, tripIds: [outcome.tripId] });
    revalidateAndRedirect(path, noticeUrl(path, "request-declined", at));
    return;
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
    revalidateAndRedirect(path, noticeUrl(path, "request-approved-not-assigned", at));
    return;
  }
  // **An approval that changed nothing says so** (issue #1339). A real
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
  revalidateAndRedirect(
    path,
    noticeUrl(path, stillNeedsInstructor ? "request-approved-ratio-open" : "request-approved", at),
  );
}
