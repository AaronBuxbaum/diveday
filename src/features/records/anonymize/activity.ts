import { and, eq, inArray, isNotNull, isNull, ne, not, notInArray, or, sql } from "drizzle-orm";
import type { AppTransaction } from "@/db/client";
import {
  activityEventsAllAudiences,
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

/** The erasure's "activity events" sweep. */
export async function scrubActivityEvents(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId, bookingIds, owned } = ctx;
  // Append-only operational history: the row (who did it, when, on which trip)
  // is the shop's record of its own work and stays; the names it carries go.
  // That is now a `code` and a `params` payload rather than a
  // sentence, and both are replaced at once by `ACTIVITY_REDACTED` — the line
  // then reads `[redacted]` exactly as it did when the sentence was the column,
  // and in the reader's own language. Rewriting the payload alone would have
  // left the verb standing, which is more history than an erasure should leave
  // behind on a person's own record.
  //
  // Two statements, because the exact handles are not enough on their own. The
  // first sweeps by booking, by actor and by subject: everything attached to a
  // seat, everything this person did themselves, and everything written *about*
  // them on their own record. That third clause is the same one
  // `pagedDiverActivity` reads under (`src/db/platform/operations.ts`) and the two move
  // together or not at all — a reader wider than this sweep would leave lines
  // legible on a record after an erasure had run.
  //
  // The name-scoped statement after it stays, for what none of the three exact
  // handles can reach: any row naming the diver while hanging off another
  // person's seat or none at all. It used to be the *only* handle on a
  // record-scoped note, whose subject lived solely inside the message text
  // ("… added a private note about Nora Quinn"); `subject_person_id` now carries
  // that outright, so the fuzzy pass is a backstop rather than the mechanism.
  //
  // The name match reads each value in `params` on its own, never the payload's
  // serialization — see `activityMessageNameMatch` for the two ways that goes
  // wrong and why one of them is this constant's own hazard wearing a new hat.
  //
  // The name match is bounded to whole words (`activityMessageNameMatch`) and
  // is skipped entirely below MIN_NAME_MATCH_CHARS. A substring match is not
  // "the right way round" at short names — it is unbounded: `Al`, `An` or `Ed`
  // as `%name%` matches inside `Dana`, `manifest` and `changed`, so erasing one
  // two-character name would replace most of the shop's operational history
  // with `[redacted]`, irreversibly, inside this transaction. At a word
  // boundary the residual over-reach is the intended one and is bounded to it:
  // an event naming a *different person with the same name* loses its wording.
  // That trade is still the right way round — a line of history against a name
  // someone asked to have forgotten — but it is a line, not the log.
  //
  // One line is field-level rather than whole-line (a deliberate
  // exception): an `order_refunded` line is a fact about the staffer who
  // refunded, and names the customer only by `subject_person_id`. Erasing the
  // customer drops that pointer and keeps nothing in `params` but the actor's
  // name, so "who refunded this order?" survives. It runs first so the
  // whole-line statement below no longer finds it by subject. A line the erased
  // person wrote, or one hanging off a seat, is left to that statement.
  // A desk-only line is the crew's same-day handoff, not the
  // shop's history: it is deleted rather than redacted, so an erasure never
  // turns one into a `[redacted]` line on a trail it was never part of. By the
  // same three handles as the redaction below; it carries no names, so the
  // name match has nothing to find in one.
  await tx
    .delete(activityEventsAllAudiences)
    .where(
      and(
        eq(activityEventsAllAudiences.shopId, shopId),
        inArray(activityEventsAllAudiences.code, [...DESK_ONLY_CODES]),
        or(
          inArray(activityEventsAllAudiences.bookingId, bookingIds),
          eq(activityEventsAllAudiences.actorPersonId, personId),
          eq(activityEventsAllAudiences.subjectPersonId, personId),
        ),
      ),
    );

  await tx
    .update(activityEventsAllAudiences)
    .set({
      subjectPersonId: null,
      params: sql`jsonb_strip_nulls(jsonb_build_object('actor', ${activityEventsAllAudiences.params} -> 'actor'))`,
    })
    .where(
      and(
        eq(activityEventsAllAudiences.shopId, shopId),
        eq(activityEventsAllAudiences.code, "order_refunded"),
        eq(activityEventsAllAudiences.subjectPersonId, personId),
        ne(activityEventsAllAudiences.actorPersonId, personId),
        isNull(activityEventsAllAudiences.bookingId),
      ),
    );

  // The same field-level treatment for a line the erased person wrote about
  // somebody else: a former staffer's medical clearance, card
  // verification or roll-call action on another diver's record. The line is
  // the shop's trail of a safety act on a third party, so its code, subject,
  // seat and trip stay, and only the actor's name goes, in the one key every
  // such payload carries it. A line about the erased person themselves, on
  // their own seat or record, is left to the whole-line statement below.
  const wroteAboutSomeoneElse = and(
    eq(activityEventsAllAudiences.actorPersonId, personId),
    or(
      isNotNull(activityEventsAllAudiences.subjectPersonId),
      isNotNull(activityEventsAllAudiences.bookingId),
    ),
    or(
      isNull(activityEventsAllAudiences.subjectPersonId),
      ne(activityEventsAllAudiences.subjectPersonId, personId),
    ),
    owned
      ? or(
          isNull(activityEventsAllAudiences.bookingId),
          notInArray(activityEventsAllAudiences.bookingId, bookingIds),
        )
      : undefined,
    sql`${activityEventsAllAudiences.params} ? 'actor'`,
    ne(activityEventsAllAudiences.code, ACTIVITY_REDACTED.code),
  );
  await tx
    .update(activityEventsAllAudiences)
    .set({
      params: sql`jsonb_set(${activityEventsAllAudiences.params}, '{actor}', to_jsonb(${ANONYMIZED_PERSON_NAME}::text))`,
    })
    .where(and(eq(activityEventsAllAudiences.shopId, shopId), wroteAboutSomeoneElse));

  await tx
    .update(activityEventsAllAudiences)
    .set(ACTIVITY_REDACTED)
    .where(
      and(
        eq(activityEventsAllAudiences.shopId, shopId),
        or(
          inArray(activityEventsAllAudiences.bookingId, bookingIds),
          and(eq(activityEventsAllAudiences.actorPersonId, personId), not(wroteAboutSomeoneElse)),
          eq(activityEventsAllAudiences.subjectPersonId, personId),
        ),
      ),
    );

  // Run second and counted separately, so the number logged is exactly the
  // rows the fuzzy handle reached *beyond* the three exact ones above — the
  // figure an owner needs to judge whether the name match over-reached.
  const nameMatch = activityMessageNameMatch(ctx.fullName);
  if (nameMatch) {
    const byName = await tx
      .update(activityEventsAllAudiences)
      .set(ACTIVITY_REDACTED)
      .where(
        and(
          eq(activityEventsAllAudiences.shopId, shopId),
          nameMatch,
          ne(activityEventsAllAudiences.code, ACTIVITY_REDACTED.code),
        ),
      )
      .returning({ id: activityEventsAllAudiences.id });
    logFuzzyMatch(ctx, "activity_event_name", byName.length);
  }
  return [];
}

/** The erasure's "buddy-team trail" sweep. */
export async function scrubBuddyTrail(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId } = ctx;
  //
  // `buddy_team_events.member_names` is denormalised on purpose — its whole job
  // is to outlive the membership rows a dissolve deletes (ADR
  // 20260804-buddy-teams) — and the table is deliberately never pruned
  // (`RETENTION_DAYS`). Both are right, and together they made it the one place
  // an erased diver's full name would otherwise stand indefinitely, still
  // rendering on the incident export's timeline. Exactly the class this file
  // already handles for `roll_call_events.note` and the `activity_events` names;
  // it was simply missed when the trail shipped.
  //
  // Matched by name and not by id for a reason there is no way around: a
  // dissolved team has no membership rows left to join through, so the names
  // *are* the only handle. Same word-boundary matcher and the same stated
  // over-reach as the activity sweep above — and the same trade, one line of a
  // team's history against a name someone asked to have forgotten.
  //
  // The **element is replaced, never removed**: the array's length is the size
  // of the team, which is a safety fact about the departure and not about the
  // person. A team of three must keep reading as a team of three.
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

/** The erasure's "reviews" sweep. */
export async function scrubReviews(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  // A published review is a public statement attributed to a named diver. The
  // words are theirs and go; the row is unpublished rather than left standing
  // over an erased byline. The shop's public average moves as a result — a real
  // cost of erasure, not something to fudge by keeping the star.
  await tx
    .update(tripReviews)
    .set({
      comment: null,
      isPublished: false,
      publishedAt: null,
      isStandout: false,
      // The thanks is the diver's too: who, the words and the
      // ruling clear together, as the shape check holds them.
      crewThanks: null,
      crewThanksPersonId: null,
      crewThanksRuling: null,
      crewThanksRuledAt: null,
      crewThanksRuledByPersonId: null,
    })
    .where(and(eq(tripReviews.shopId, shopId), eq(tripReviews.personId, personId)));
  // The shop's reply under those reviews answered words that are
  // gone now, and is free text that may well greet the diver by name. Its
  // words are blanked and the row deleted, every version, live or not.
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
  // The moderation trail is kept for ever (`src/features/records/retention/rules.ts`), and its
  // `reason_note` is a moderator's own words about a review: on the diver's
  // own reviews it is about what they wrote. The row (who acted, what, why by
  // code) stays; the words become `[redacted]`, never null, since an `other`
  // reason must carry a note. A note on someone else's review that names the
  // diver is not swept.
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

/** The erasure's "the private word" sweep. */
export async function scrubPrivateWord(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  // A pulse is free text a diver typed on their phone about their day (ADR
  // 20260904-reef-all-the-way-down, D40). Nothing bounds it to "the gear was
  // bad": it is whatever they wanted this shop to know, under their name.
  //
  // The note goes and the row stays, which is the same call the review above
  // makes and for the same reason — the shop's record that it received and
  // settled a piece of feedback is operational, the words are the diver's. A
  // withdrawn pulse is scrubbed too: `deleted_at` is the diver taking it back,
  // not an erasure, and the text was still on file.
  //
  // Missed when this table shipped, and found by a `security-reviewer` pass
  // rather than by anything mechanical: nothing enumerates the person-scoped
  // tables, so the next one can be forgotten the same way.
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
