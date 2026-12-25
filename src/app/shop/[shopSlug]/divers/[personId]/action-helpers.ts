/**
 * What the diver record's action files share: the session-and-live-staff gate every one of them
 * opens with (`requireDiverActionContext`), and where an outcome lands the reader (`backTo`,
 * `successUrl`).
 */
import { notFound } from "next/navigation";
import { z } from "zod";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { getMergedIntoPersonId } from "@/db/people/people";
import { diverRecordIsClear } from "@/features/people/diver-record";
import {
  type ActionContext,
  type AskingContext,
  arrive,
  land,
} from "@/features/platform/server-action";
import { isStaff } from "@/lib/accounts/authz";
import { type NoticeArg, noticeUrl } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";

/** Where on the record a form's outcome should put the reader. */
const FORM_ANCHORS: Record<string, string> = {
  cards: "#certifications",
  "last-dive": "#last-dive",
  waiver: "#waiver",
  fit: "#gear",
  shelf: "#shelf",
  story: "#the-story",
  notes: "#notes",
  reply: "#conversation",
  book: "#book-departure",
  remove: "#remove",
  restore: "#removed-heading",
  erase: "#erase-heading",
  "guardian-email": "#guardian-email-heading",
  merge: "#merge",
  // `details` sits under the header, which is where a redirect lands anyway.
};

/**
 * The record's URL carrying one form's outcome: the code, the form it belongs
 * to (`resolveDiverNotice`), and the anchor that puts that form on screen.
 */
export function backTo<Code extends string>(
  base: string,
  notice: NoticeArg<Code>,
  form?: string,
  card?: string,
) {
  // The anchor rides on the path so `noticeUrl` keeps the query ahead of it;
  // `form` and `card` drop out of the query entirely when there is none.
  return noticeUrl(formAt(base, form), notice, { form, card });
}

function formAt(base: string, form: string | undefined): string {
  return `${base}${form ? (FORM_ANCHORS[form] ?? "") : ""}`;
}

export function refuseAt(ctx: AskingContext, base: string, form: string): never {
  return ctx.refuse(formAt(base, form), { form });
}

/**
 * **Is this token still somebody's job?** — the liveness gate every card action
 * on this page passes before it writes.
 *
 * Deliberately **not** a role predicate. `isStaff` asks "are you staff at this
 * shop at all", which every crew role answers yes to, so capturing, reviewing,
 * deleting and restoring a card stay exactly as open as they have always been
 * and H-20260814-may-sight-card — the open product-owner question about *which* roles may sight a
 * card — is untouched. What it adds is the one thing a JWT cannot tell you: an
 * account since demoted, removed or disabled still holds a valid token until it
 * expires, and `requireStaffSession` will hand it back.
 *
 * It matters most on the strongest acts, which is where it was missing longest.
 * `reviewCard` and `reviewCard` are the single moment a
 * stranger's typing becomes `verified` — the state readiness,
 * `decideTripAdmission`, every course prerequisite, the depth advisory and the
 * nitrox fill gate all read — and `createCard` mints that state
 * outright. A revoked account could do both.
 * One helper rather than a copy per action, so the next card action added here
 * cannot quietly ship without it.
 */
export async function isLiveStaff(db: AppDb, shopId: string, personId: string): Promise<boolean> {
  const roles = await loadActiveStaffRoles(db, shopId, personId);
  return Boolean(roles && isStaff(roles));
}

/** Shared preamble for every mutation bound to this record's route segment. */
export async function requireDiverActionContext(
  ctx: ActionContext,
  rawPersonId: string,
  unauthorizedNotice: string,
  form?: string,
) {
  const personId = uuidParam(rawPersonId);
  if (!personId) notFound();

  const { db, session: staff } = ctx;
  const base = ctx.path("divers", personId);
  if (!(await isLiveStaff(db, ctx.shopId, ctx.personId))) {
    arrive(land(backTo(base, unauthorizedNotice, form)));
  }
  // A form opened on a record that has since been merged away posts here with the old id.
  const mergedInto = await getMergedIntoPersonId(db, ctx.shopId, personId);
  if (mergedInto) arrive(land(ctx.path("divers", mergedInto), "merged-record-moved"));
  return { base, db, personId, staff };
}

/** The record an action is bound to: its person id, narrowed to a uuid by `requireDiverActionContext`. */
export const diverBound = z.string();

/**
 * **The one card a staffer is holding, whichever table it belongs in.** Two forms — one for a
 * level, one for a specialty or a nitrox card — became one when the record's two certification
 * sections merged into a single group (ADR 20260827-people-not-lists, decision 1).
 */
/**
 * **The success notice, unless that was the last thing.** The three acts that can close a record's
 * final open item — verifying a level card, verifying a specialty or nitrox card, recording a paper
 * signature — ask the record afterwards whether anything is still waiting, and answer with
 * `diver-clear` when nothing is (ADR 20260827-people-not-lists's "Delight — the last thing clears";
 * the accent rule is 20260827-clearwater-surface-language decision 11).
 */
export async function successUrl(
  context: { base: string; db: AppDb; personId: string; staff: { user: { shopId: string } } },
  notice: string,
  form: string,
  succeeded: boolean,
): Promise<string> {
  if (!succeeded) return backTo(context.base, notice, form);
  const clear = await diverRecordIsClear(context.db, context.staff.user.shopId, context.personId);
  // No `?form=`: the moment belongs to the masthead, which is where the
  // `diver-clear` entry in `NOTICE_KEYS` files it.
  return clear ? backTo(context.base, "diver-clear") : backTo(context.base, notice, form);
}
