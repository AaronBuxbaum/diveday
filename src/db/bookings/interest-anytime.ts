import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { issueCapability, verifyCapability } from "@/db/accounts/capabilities";
import { getTripRequirements, getTripSiteRequirement } from "@/db/boarding/readiness";
import { specialtyCardSpecialty } from "@/db/certifications/card-columns";
import {
  listCertificationSummaries,
  recordSelfDeclaredCards,
} from "@/db/certifications/self-declared-cards";
import type { AppDb, DbExecutor } from "@/db/client";
import { findOrCreatePerson } from "@/db/people/people";
import { unshownOrder } from "@/db/platform/query-helpers";
import {
  cards,
  type DiveSpecialty,
  type Interest,
  includingRemoved,
  interests,
  type Person,
  peopleWithRemoved,
  shops,
} from "@/db/schema";
import {
  type CourseTargetInfo,
  filterEligibleLastMinuteRecipients,
  type LastMinuteDepartureBar,
  type LastMinuteListWindow,
  type LastMinuteRecipientReview,
  lastMinuteEntryMatchesTripDate,
  orderLastMinuteRecipients,
  reviewLastMinuteRecipients,
} from "@/lib/bookings/interests";
import type { DiveDeclaration } from "@/lib/certifications/dive-declaration";
import { toEmail } from "@/lib/people/email";
import { nowDate } from "@/lib/time/clock";
import { toDateInputValue, utcToWallTime } from "@/lib/time/zoned";
import { unionRequirements } from "@/lib/waivers/requirement";

/** The last-minute list (ADR 20261017-one-interest-with-a-scope): a shop-wide standing ask, never a claim on a boat. */

export type AnytimeAsk = {
  shopId: string;
  fullName: string;
  email: string;
  phone?: string;
  /** Date-only (YYYY-MM-DD); either bound omitted means "no preference" on that side. */
  availableFrom?: string;
  availableUntil?: string;
  /** Self-declared on the person (`recordSelfDeclaredCards`); empty records nothing. */
  declaration?: DiveDeclaration;
};

export type AnytimeAskOutcome = { interestId: string; personName: string };

/** Add or reopen a shop-wide last-minute interest; a re-submit overwrites the window and reopens an unsubscribe. */
export async function askAnytime(db: AppDb, input: AnytimeAsk): Promise<AnytimeAskOutcome> {
  const email = toEmail(input.email);
  const fullName = input.fullName.trim();
  const availableFrom = input.availableFrom || null;
  const availableUntil = input.availableUntil || null;

  return db.transaction(async (tx) => {
    const { person, nameMatches } = await findOrCreatePerson(tx, {
      shopId: input.shopId,
      fullName,
      email,
      phone: input.phone,
      origin: "last_minute",
    });

    // Same transaction as the interest; the anti-displacement rule makes it safe on an open form.
    // Only when `nameMatches` (H-20260724-one-person-per-email); the interest itself is still created.
    if (nameMatches) {
      await recordSelfDeclaredCards(tx, {
        shopId: input.shopId,
        personId: person.id,
        level: input.declaration?.level,
        agency: input.declaration?.agency,
        identifier: input.declaration?.identifier,
        noCertification: input.declaration?.noCertification,
        nitrox: input.declaration?.nitrox,
      });
    }

    const [interest] = await tx
      .insert(interests)
      .values({
        shopId: input.shopId,
        scope: "anytime",
        askedBy: "diver",
        personId: person.id,
        availableFrom,
        availableUntil,
      })
      .onConflictDoUpdate({
        target: [interests.shopId, interests.personId],
        targetWhere: sql`${interests.scope} = 'anytime'`,
        set: { availableFrom, availableUntil, closedAt: null, closedAs: null },
      })
      .returning({ id: interests.id });
    if (!interest) throw new Error("askAnytime: upsert returned no row");
    return { interestId: interest.id, personName: person.fullName };
  });
}

/** An open last-minute-list interest and the person it belongs to. */
export type AnytimeInterestRow = { interest: Interest; person: Person };

/** Open anytime interests, oldest first; none while the list is switched off (ADR 20261005-optional-shop-features). */
export async function listOpenAnytimeInterests(
  db: DbExecutor,
  shopId: string,
): Promise<AnytimeInterestRow[]> {
  return db
    .select({ interest: interests, person: peopleWithRemoved })
    .from(interests)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, interests.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .innerJoin(shops, eq(shops.id, interests.shopId))
    .where(
      and(
        eq(interests.shopId, shopId),
        eq(interests.scope, "anytime"),
        eq(shops.lastMinuteListEnabled, true),
        isNull(interests.closedAt),
      ),
    )
    .orderBy(asc(interests.askedAt), asc(peopleWithRemoved.fullName), asc(interests.id));
}

/** Open anytime windows only, for Today's queue; empty while the list is off. */
export async function listOpenAnytimeWindows(
  db: DbExecutor,
  shopId: string,
): Promise<LastMinuteListWindow[]> {
  return db
    .select({ availableFrom: interests.availableFrom, availableUntil: interests.availableUntil })
    .from(interests)
    .innerJoin(shops, eq(shops.id, interests.shopId))
    .where(
      and(
        eq(interests.shopId, shopId),
        eq(interests.scope, "anytime"),
        eq(shops.lastMinuteListEnabled, true),
        isNull(interests.closedAt),
      ),
    );
}

/** The departure an anytime read is made for. */
export type AnytimeTrip = {
  id: string;
  startsAt: Date;
  /** The course this session teaches, when it is one: its target narrows who is eligible. */
  course?: CourseTargetInfo | null;
};

export type AnytimeCoveringOptions = {
  /** The shop's zone; read when absent. */
  timezone?: string;
  /** The departure's effective gate (its own requirement folded with its sites); read when absent. */
  requirement?: LastMinuteDepartureBar | null;
  /** Only divers with an email an offer could go to (the deal needs one). On by default. */
  requireEmail?: boolean;
  /** The preview cap; `LAST_MINUTE_RECIPIENT_PREVIEW_LIMIT` when absent. */
  limit?: number;
};

/** One recipient the panel draws: the interest, the person, and what is known about their card. */
export type AnytimeRecipient = AnytimeInterestRow & {
  certification: Awaited<ReturnType<typeof listCertificationSummaries>> extends Map<
    string,
    infer Summary
  >
    ? Summary | null
    : never;
};

export type AnytimeInterestsCovering = {
  /** Open interests whose stated window covers the departure's day, before the eligibility filter. */
  matched: AnytimeInterestRow[];
  /** Recipients in send order: this departure's wait-listers first; below-bar filter applied, uncapped. */
  eligible: AnytimeRecipient[];
  /** The panel's third group: the first `limit` of `eligible`, risky names first, and the counts. */
  review: LastMinuteRecipientReview<AnytimeRecipient>;
};

/** Specialty cards on file, read only when the departure asks for one; shared by the send and the panel. */
export async function specialtiesForFit(
  db: DbExecutor,
  shopId: string,
  personIds: readonly string[],
  requirement: { requiredSpecialties: readonly DiveSpecialty[] } | null,
): Promise<Map<string, DiveSpecialty[]>> {
  const specialties = new Map<string, DiveSpecialty[]>();
  if ((requirement?.requiredSpecialties.length ?? 0) === 0 || personIds.length === 0) {
    return specialties;
  }
  const rows = await db
    .select({
      personId: cards.personId,
      specialty: specialtyCardSpecialty,
    })
    .from(cards)
    .where(
      and(
        eq(cards.kind, "specialty"),
        eq(cards.shopId, shopId),
        inArray(cards.personId, [...personIds]),
        isNull(cards.deletedAt),
      ),
    );
  for (const row of rows) {
    specialties.set(row.personId, [...(specialties.get(row.personId) ?? []), row.specialty]);
  }
  return specialties;
}

/**
 * Who a bulk offer would reach: open anytime interests covering the day with an address, filtered by
 * `filterEligibleLastMinuteRecipients`; the review (`reviewLastMinuteRecipients`) only informs.
 */
export async function listAnytimeInterestsCovering(
  db: DbExecutor,
  shopId: string,
  trip: AnytimeTrip,
  options: AnytimeCoveringOptions = {},
): Promise<AnytimeInterestsCovering> {
  const timezone =
    options.timezone ??
    (
      await db.select({ timezone: shops.timezone }).from(shops).where(eq(shops.id, shopId)).limit(1)
    )[0]?.timezone ??
    "UTC";
  const tripDateIso = toDateInputValue(utcToWallTime(trip.startsAt, timezone));
  const requirement =
    options.requirement !== undefined
      ? options.requirement
      : unionRequirements(
          await getTripRequirements(db, shopId, trip.id),
          await getTripSiteRequirement(db, shopId, trip.id),
        );

  const matched = (await listOpenAnytimeInterests(db, shopId)).filter(({ interest }) =>
    lastMinuteEntryMatchesTripDate(interest, tripDateIso),
  );
  const reachable =
    options.requireEmail === false
      ? matched
      : matched.filter(({ person }) => Boolean(person.email));

  const waitlisted = await db
    .select({ personId: interests.personId })
    .from(interests)
    .where(
      and(
        eq(interests.shopId, shopId),
        eq(interests.scope, "departure"),
        eq(interests.tripId, trip.id),
        eq(interests.askedBy, "diver"),
      ),
    )
    .orderBy(...unshownOrder(asc(interests.askedAt), asc(interests.id)));

  const reachableIds = reachable.map(({ person }) => person.id);
  const summaries = await listCertificationSummaries(db, shopId, reachableIds);
  const specialties = await specialtiesForFit(db, shopId, reachableIds, requirement);
  const eligible = orderLastMinuteRecipients(
    filterEligibleLastMinuteRecipients(
      reachable.map((row) => ({
        ...row,
        certification: summaries.get(row.person.id) ?? null,
        specialties: specialties.get(row.person.id) ?? [],
      })),
      requirement,
      trip.course ?? null,
    ),
    waitlisted.flatMap(({ personId }) => (personId ? [personId] : [])),
  );
  return {
    matched,
    eligible,
    review: reviewLastMinuteRecipients(eligible, requirement, options.limit),
  };
}

/** A fresh non-expiring unsubscribe link per recipient per blast (`interest_unsubscribe`; see `CAPABILITY_POLICY`). */
export async function issueInterestUnsubscribeToken(
  db: DbExecutor,
  input: { shopId: string; interestId: string },
): Promise<string> {
  return issueCapability(db, {
    purpose: "interest_unsubscribe",
    shopId: input.shopId,
    subjectId: input.interestId,
  });
}

export type InterestUnsubscribeContext = {
  shopId: string;
  shopName: string;
  interestId: string;
  alreadyUnsubscribed: boolean;
};

/** Token to interest, or null; an already-closed interest still resolves, to show "already unsubscribed". */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function resolveInterestUnsubscribeToken(
  db: DbExecutor,
  token: string,
): Promise<InterestUnsubscribeContext | null> {
  const capability = await verifyCapability(db, { purpose: "interest_unsubscribe", token });
  if (!capability) return null;
  const [row] = await db
    .select({
      shopName: shops.name,
      interestId: interests.id,
      closedAt: interests.closedAt,
    })
    .from(interests)
    .innerJoin(shops, eq(shops.id, interests.shopId))
    .where(and(eq(interests.id, capability.subjectId), eq(interests.shopId, capability.shopId)))
    .limit(1);
  if (!row) return null;
  return {
    shopId: capability.shopId,
    shopName: row.shopName,
    interestId: row.interestId,
    alreadyUnsubscribed: row.closedAt !== null,
  };
}

/** Close the token's interest as `unsubscribed`, kept as history; idempotent, never rewriting the first close. */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function unsubscribeAnytimeInterestByToken(
  db: AppDb,
  input: { token: string; now?: Date },
): Promise<InterestUnsubscribeContext | null> {
  const context = await resolveInterestUnsubscribeToken(db, input.token);
  if (!context) return null;
  await db
    .update(interests)
    .set({ closedAt: input.now ?? nowDate(), closedAs: "unsubscribed" })
    .where(
      and(
        eq(interests.id, context.interestId),
        eq(interests.shopId, context.shopId),
        eq(interests.scope, "anytime"),
        isNull(interests.closedAt),
      ),
    );
  return context;
}
