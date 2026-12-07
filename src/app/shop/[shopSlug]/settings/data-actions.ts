"use server";

import { z } from "zod";
import { canPersonErasePersonalData, canPersonManageShopSettings } from "@/db/accounts/authz";
import { retryMediaDeletion } from "@/db/platform/media-deletions";
import { formValue, text } from "@/features/platform/form-parse";
import { defineAnswer } from "@/features/platform/server-action";
import {
  dischargeProcessorErasure,
  retryProcessorErasure,
} from "@/features/records/processor-erasure";

/* -------------------------------------------------------------------------- *
 * Data-compliance queues (the "Data" group)
 *
 * Two jobs the shop still owes on data it promised to remove: a stored file a
 * provider delete never got rid of (CR-012) and an erasure that didn't land at
 * Stripe (ADR 20260803-processor-erasure-obligations). They lived at the bottom
 * of the monthly report until the report became only a report; "what happened
 * to data we said we'd delete?" is the Data group's question, and this page is
 * where it is now asked.
 *
 * The gates are unchanged in substance. The media retry moved from the reports
 * gate to the settings gate — the same `isOwnerOrManager` role set, so nobody
 * gained or lost the button — and both processor-erasure actions keep the
 * owner-only `canPersonErasePersonalData` they always had. Each re-checks
 * server-side and returns silently on refusal rather than trusting the page
 * that rendered the form.
 *
 * They call the predicates directly rather than through `SETTINGS_GATE`
 * (`./action-gates.ts`): that gate lands on `?notice=not-authorized`, which is
 * the right answer for a card the page renders for everyone and wrong for a
 * panel it renders for nobody who would be refused. A hand-made post here gets
 * silence, not an explanation of a control that was never on screen.
 *
 * The path they revalidate comes from the session's shop, never from a bound
 * argument, as every declared action's does.
 * -------------------------------------------------------------------------- */

const attemptForm = z.object({ attemptId: text() });
/**
 * A uuid or nothing: a hand-made post with anything else is refused here,
 * quietly, rather than reaching Postgres as a failed uuid comparison.
 */
const obligationForm = z.object({
  obligationId: formValue().transform((value) => z.uuid().safeParse(value).data ?? null),
});

/**
 * The "Retry" for a stuck provider delete (CR-012) — same owner/manager weight
 * as every other control on this page, so a crew member can't reach it by
 * posting directly to the action.
 */
export const retryMediaDeletionAction = defineAnswer({
  gate: "staff",
  input: attemptForm,
  run: async (ctx, { attemptId }): Promise<void> => {
    if (!(await canPersonManageShopSettings(ctx.db, ctx.shopId, ctx.personId))) return;
    if (!attemptId) return;
    await retryMediaDeletion(ctx.db, ctx.shopId, attemptId);
    ctx.revalidate(ctx.path("settings"));
  },
});

/**
 * Re-attempt a Stripe customer delete erasure could not land
 * (ADR 20260803-processor-erasure-obligations) — the manual companion to the
 * nightly retry, for an owner who has just fixed whatever was broken (a
 * reconnected Stripe account, an outage that has passed) and does not want to
 * wait for the next tick.
 *
 * Same erasure gate as the attestation below: this makes a destructive call
 * against the shop's Stripe account, so it is not a settings-reader's button.
 */
export const retryProcessorErasureAction = defineAnswer({
  gate: "staff",
  input: obligationForm,
  run: async (ctx, { obligationId }): Promise<void> => {
    if (!(await canPersonErasePersonalData(ctx.db, ctx.shopId, ctx.personId))) return;
    if (!obligationId) return;
    await retryProcessorErasure(ctx.db, ctx.shopId, obligationId);
    ctx.revalidate(ctx.path("settings"));
  },
});

/**
 * Mark a processor-side erasure done (ADR 20260803-processor-erasure-obligations).
 *
 * This is the *only* way an invoice-snapshot obligation ever closes: no API
 * reaches the name and email Stripe copied onto a finalized invoice, so an
 * owner attests they filed Stripe's data-deletion request.
 *
 * Gated on `canPersonErasePersonalData`, not on the settings gate the panel is
 * *read* behind: this is an attestation that a diver's data is gone from
 * Stripe, and only the role that could order the erasure may declare it
 * finished. A manager who can read the panel sees the outstanding work and
 * cannot sign it off.
 */
export const dischargeProcessorErasureAction = defineAnswer({
  gate: "staff",
  input: obligationForm,
  run: async (ctx, { obligationId }): Promise<void> => {
    if (!(await canPersonErasePersonalData(ctx.db, ctx.shopId, ctx.personId))) return;
    if (!obligationId) return;
    await dischargeProcessorErasure(ctx.db, {
      shopId: ctx.shopId,
      obligationId,
      actorPersonId: ctx.personId,
    });
    ctx.revalidate(ctx.path("settings"));
  },
});
