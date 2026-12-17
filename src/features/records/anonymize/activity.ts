import { and, eq, inArray, isNotNull, isNull, ne, not, notInArray, or, sql } from "drizzle-orm";
import type { AppTransaction } from "@/db/client";
import {
  activityEvents,
  buddyTeamEvents,
  recapPulses,
  reviewModerationEvents,
  reviewReplies,
  tripReviews,
} from "@/db/schema/index";
import { ANONYMIZED_PERSON_NAME, REDACTED_TEXT } from "@/features/records/anonymization";
import type { ScrubSectionContext } from "@/features/records/anonymize/context";
import {
  activityMessageNameMatch,
  buddyMemberNameMatch,
  logFuzzyMatch,
  REDACTED_REPLY,
} from "@/features/records/anonymize/names";
import type { ProcessorErasureTargetInput } from "@/features/records/processor-erasure";
import { ACTIVITY_REDACTED, DESK_ONLY_CODES } from "@/lib/records/activity";

export async function scrubActivityEvents(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, bookingIds, owned } = ctx;
  // The row stays as the shop's history; `code` and `params` both become `ACTIVITY_REDACTED`.
  // The exact handles (booking, actor, subject) match `pagedDiverActivity`'s reader and must move with it.
  // The name match after them is a backstop for rows naming the diver elsewhere: whole words only
  // (`activityMessageNameMatch`) and skipped below MIN_NAME_MATCH_CHARS, since a substring match on a short
  // name would redact most of the log, irreversibly. A namesake's line losing its wording is the accepted cost.
  // An `order_refunded` line keeps the refunding staffer's name: field-level, run first.
  // A desk-only line is deleted rather than redacted: it was never part of the shop's history.
  await tx
    .delete(activityEvents)
    .where(
      and(
        eq(activityEvents.shopId, shopId),
        inArray(activityEvents.code, [...DESK_ONLY_CODES]),
        or(
          inArray(activityEvents.bookingId, bookingIds),
          eq(activityEvents.actorPersonId, personId),
          eq(activityEvents.subjectPersonId, personId),
        ),
      ),
    );

  await tx
    .update(activityEvents)
    .set({
      subjectPersonId: null,
      params: sql`jsonb_strip_nulls(jsonb_build_object('actor', ${activityEvents.params} -> 'actor'))`,
    })
    .where(
      and(
        eq(activityEvents.shopId, shopId),
        eq(activityEvents.code, "order_refunded"),
        eq(activityEvents.subjectPersonId, personId),
        ne(activityEvents.actorPersonId, personId),
        isNull(activityEvents.bookingId),
      ),
    );

  // A line the erased person wrote about somebody else keeps its code, subject, seat and trip; only the
  // actor's name goes.
  const wroteAboutSomeoneElse = and(
    eq(activityEvents.actorPersonId, personId),
    or(isNotNull(activityEvents.subjectPersonId), isNotNull(activityEvents.bookingId)),
    or(isNull(activityEvents.subjectPersonId), ne(activityEvents.subjectPersonId, personId)),
    owned
      ? or(isNull(activityEvents.bookingId), notInArray(activityEvents.bookingId, bookingIds))
      : undefined,
    sql`${activityEvents.params} ? 'actor'`,
    ne(activityEvents.code, ACTIVITY_REDACTED.code),
  );
  await tx
    .update(activityEvents)
    .set({
      params: sql`jsonb_set(${activityEvents.params}, '{actor}', to_jsonb(${ANONYMIZED_PERSON_NAME}::text))`,
    })
    .where(and(eq(activityEvents.shopId, shopId), wroteAboutSomeoneElse));

  await tx
    .update(activityEvents)
    .set(ACTIVITY_REDACTED)
    .where(
      and(
        eq(activityEvents.shopId, shopId),
        or(
          inArray(activityEvents.bookingId, bookingIds),
          and(eq(activityEvents.actorPersonId, personId), not(wroteAboutSomeoneElse)),
          eq(activityEvents.subjectPersonId, personId),
        ),
      ),
    );

  // Counted separately: the rows the name match reached beyond the exact handles, so an owner can judge over-reach.
  const nameMatch = activityMessageNameMatch(ctx.fullName);
  if (nameMatch) {
    const byName = await tx
      .update(activityEvents)
      .set(ACTIVITY_REDACTED)
      .where(
        and(
          eq(activityEvents.shopId, shopId),
          nameMatch,
          ne(activityEvents.code, ACTIVITY_REDACTED.code),
        ),
      )
      .returning({ id: activityEvents.id });
    logFuzzyMatch(ctx, "activity_event_name", byName.length);
  }
  return [];
}

export async function scrubBuddyTrail(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId } = ctx;
  // `buddy_team_events.member_names` is denormalised to outlive dissolved teams and never pruned, so names
  // are the only handle (same word-boundary matcher and trade as the activity sweep). The element is replaced,
  // never removed: the team's size is a safety fact about the departure.
  const buddyNameMatch = buddyMemberNameMatch(ctx.fullName);
  if (buddyNameMatch) {
    const scrubbed = await tx
      // biome-ignore lint/plugin/buddyTeamWrite: erasure redacts the erased person's name inside past team events and keeps every element, so the trail still counts the team
      .update(buddyTeamEvents)
      .set({
        memberNames: sql`(
          select coalesce(jsonb_agg(
            case when name ~* ${buddyNameMatch} then to_jsonb(${REDACTED_TEXT}::text) else to_jsonb(name) end
            order by ord
          ), '[]'::jsonb)
          from jsonb_array_elements_text(${buddyTeamEvents.memberNames}) with ordinality as t(name, ord)
        )`,
      })
      .where(
        and(
          eq(buddyTeamEvents.shopId, shopId),
          sql`exists (
        select 1 from jsonb_array_elements_text(${buddyTeamEvents.memberNames}) as t(name)
        where t.name ~* ${buddyNameMatch}
      )`,
        ),
      )
      .returning({ id: buddyTeamEvents.id });
    logFuzzyMatch(ctx, "buddy_team_event_name", scrubbed.length);
  }
  return [];
}

export async function scrubReviews(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  // The words go and the row is unpublished. The public average moving is a real cost of erasure.
  await tx
    .update(tripReviews)
    .set({
      comment: null,
      isPublished: false,
      publishedAt: null,
      isStandout: false,
      // Who, words and ruling clear together, as the shape check holds them.
      crewThanks: null,
      crewThanksPersonId: null,
      crewThanksRuling: null,
      crewThanksRuledAt: null,
      crewThanksRuledByPersonId: null,
    })
    .where(and(eq(tripReviews.shopId, shopId), eq(tripReviews.personId, personId)));
  // The shop's reply answered words that are gone and may greet the diver by name: every version goes.
  await tx
    .update(reviewReplies)
    .set({ body: REDACTED_REPLY, deletedAt: sql`coalesce(${reviewReplies.deletedAt}, now())` })
    .where(
      and(
        eq(reviewReplies.shopId, shopId),
        inArray(
          reviewReplies.reviewId,
          tx
            .select({ id: tripReviews.id })
            .from(tripReviews)
            .where(and(eq(tripReviews.shopId, shopId), eq(tripReviews.personId, personId))),
        ),
      ),
    );
  // The moderation trail is kept forever; on the diver's own reviews the note is about their words, so it
  // becomes `[redacted]` (never null: an `other` reason needs a note).
  await tx
    .update(reviewModerationEvents)
    .set({ reasonNote: REDACTED_TEXT })
    .where(
      and(
        eq(reviewModerationEvents.shopId, shopId),
        isNotNull(reviewModerationEvents.reasonNote),
        ne(reviewModerationEvents.reasonNote, REDACTED_TEXT),
        inArray(
          reviewModerationEvents.reviewId,
          tx
            .select({ id: tripReviews.id })
            .from(tripReviews)
            .where(and(eq(tripReviews.shopId, shopId), eq(tripReviews.personId, personId))),
        ),
      ),
    );
  return [];
}

export async function scrubPrivateWord(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  // A pulse is free text from the diver (ADR 20260904-reef-all-the-way-down): the note goes, the row stays,
  // withdrawn ones too. Nothing enumerates person-scoped tables, so a new one can be forgotten the same way.
  await tx
    .update(recapPulses)
    .set({ note: null })
    .where(
      and(
        eq(recapPulses.shopId, shopId),
        eq(recapPulses.personId, personId),
        isNotNull(recapPulses.note),
      ),
    );
  return [];
}
