"use server";

import { z } from "zod";
import { deliverSeatOffer } from "@/db/bookings/interest-offers";
import { CARD_KINDS, setCardProcessed } from "@/features/certifications/agency-processing";
import { createInvitationUnderCooldown } from "@/features/crew-and-boats/invite-suggestions";
import { formValue } from "@/features/platform/form-parse";
import { type ActionContext, defineAction, land } from "@/features/platform/server-action";
import { ladderInviteRefusal } from "@/features/training/course-ladder";
import { nowDate } from "@/lib/time/clock";

const inviteSchema = z.object({ personId: z.uuid(), tripId: z.uuid() });

const followUp = (ctx: ActionContext) => ctx.path("courses", "follow-up");

/**
 * **Invite one diver from the course ladder to the next course's session**
 * (H-20261014-one-to-one-invite): one at a time, staff-chosen, for a named
 * session. The posted ids are re-checked rather than trusted (security review
 * N3, dive-domain review F3): the trip must be a live session of a course,
 * the person must not hold its card already or be under its minimum age, and,
 * under the cooldown's lock, the session must still be public, scheduled,
 * with a seat and open to this diver, and nobody may have had an invite in
 * the last 30 days. The same cold invitation a departure's "Invite" sends, so
 * it carries the courtesy unsubscribe and skips a diver who turned optional
 * mail off.
 */
export const inviteToCourseSessionAction = defineAction({
  gate: "staff",
  input: inviteSchema,
  invalid: (ctx) => land(followUp(ctx), "invite-failed"),
  run: async (ctx, { personId, tripId }) => {
    const { session, db, shopId, shopSlug } = ctx;
    const shop = await ctx.shop();
    const back = followUp(ctx);
    const refusal = await ladderInviteRefusal(db, {
      shopId,
      personId,
      tripId,
      timeZone: shop.timezone,
    });
    if (refusal) return land(back, "invite-unavailable");
    const outcome = await createInvitationUnderCooldown(db, {
      shopId,
      tripId,
      personId,
      createdByPersonId: session.user.personId,
      now: nowDate(),
    });
    if (outcome.status === "cooldown") return land(back, "invite-cooldown");
    if (outcome.status === "unavailable") return land(back, "invite-unavailable");
    const delivery =
      outcome.status === "created"
        ? await deliverSeatOffer(db, {
            shopId,
            shopSlug,
            tripId,
            interestId: outcome.interestId,
            initiatedBy: "shop",
          })
        : null;
    return land(
      back,
      delivery === "sent"
        ? "invite-sent"
        : delivery === "opted_out"
          ? "invite-opted-out"
          : "invite-failed",
    );
  },
});

const processedSchema = z.object({ certificationId: z.uuid(), kind: z.enum(CARD_KINDS) });

/**
 * **"Processed" on the course page's list of cards to process**: the same stamp as the session
 * roster's tick. Scoped to this
 * shop's own issued cards by the writer.
 */
export const markCardProcessedFromCoursesAction = defineAction({
  gate: "staff",
  input: z.object({ certificationId: formValue(), cardKind: formValue() }),
  run: async (ctx, form) => {
    const back = followUp(ctx);
    const parsed = processedSchema.safeParse({
      certificationId: form.certificationId,
      kind: form.cardKind,
    });
    if (!parsed.success) return land(back);
    await setCardProcessed(ctx.db, {
      shopId: ctx.shopId,
      kind: parsed.data.kind,
      certificationId: parsed.data.certificationId,
      actorPersonId: ctx.personId,
      processed: true,
      now: nowDate(),
    });
    return land(back);
  },
});
