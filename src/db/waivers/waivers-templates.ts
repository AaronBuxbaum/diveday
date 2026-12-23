/** Waivers: the release text, its versions, saving one, and a change's exposure. Import via `./waivers`. */
import { and, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { asInteger } from "@/db/platform/sql-values";
import {
  bookings,
  includingRemoved,
  people,
  peopleWithRemoved,
  shops,
  trips,
  type waiverDeliveryChannel,
  waiverMaterialityDecisions,
  waiverRecords,
  waiverTemplates,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { operationalWindow } from "@/lib/day/operational-window";
import { nowDate } from "@/lib/time/clock";
import {
  questionsNotAskedBy,
  type ShopAnswer,
  type ShopQuestion,
  shopQuestionsEqual,
} from "@/lib/waivers/waiver-questions";
import { DEFAULT_WAIVER_TITLE, isCompletedWaiverCurrent } from "@/lib/waivers/waivers";

/** The three ways a shop hands a link over — the schema enum, named for callers. */
export type WaiverDeliveryChannel = (typeof waiverDeliveryChannel.enumValues)[number];

export type SaveWaiverTemplateInput = {
  shopId: string;
  /** Omitted by the editor: the title is immutable, so the current one carries forward. */
  title?: string;
  body: string;
  /** Shop questions via `parseShopQuestions`; omitted, the current list carries forward. */
  questions?: ShopQuestion[];
  /** Explicit human answer for an edit that may affect existing signatures. */
  material?: boolean;
  /** Staff member who made the materiality assertion. Required by the UI path. */
  actorPersonId?: string;
};

/** One waiver per shop, an append-only chain of versions; new links snapshot the newest. */
export async function getCurrentWaiverTemplate(db: DbExecutor, shopId: string) {
  const [template] = await db
    .select()
    .from(waiverTemplates)
    .where(and(eq(waiverTemplates.shopId, shopId), isNull(waiverTemplates.deletedAt)))
    // `version`, never `createdAt` (transaction time, taken before the lock).
    .orderBy(desc(waiverTemplates.version))
    .limit(1);
  return template ?? null;
}

/** The current material generation alone, for readiness (`isCompletedWaiverCurrent`), without the body. */
export async function getCurrentWaiverGeneration(
  db: DbExecutor,
  shopId: string,
  /** The generation in force at this instant (newest saved by then), else the current one. */
  asOf?: Date,
): Promise<{ materialGeneration: number } | null> {
  if (asOf) {
    const [then] = await db
      .select({ materialGeneration: waiverTemplates.materialGeneration })
      .from(waiverTemplates)
      .where(
        and(
          eq(waiverTemplates.shopId, shopId),
          isNull(waiverTemplates.deletedAt),
          lte(waiverTemplates.createdAt, asOf),
        ),
      )
      // `version` orders, as below; `createdAt` only says which versions
      // existed by then, which a save race of milliseconds cannot move.
      .orderBy(desc(waiverTemplates.version))
      .limit(1);
    if (then) return then;
  }
  const [template] = await db
    .select({ materialGeneration: waiverTemplates.materialGeneration })
    .from(waiverTemplates)
    .where(and(eq(waiverTemplates.shopId, shopId), isNull(waiverTemplates.deletedAt)))
    // `version`, never `createdAt` (transaction time, taken before the lock).
    .orderBy(desc(waiverTemplates.version))
    .limit(1);
  return template ?? null;
}

/** The same generation as a column of another read, which then costs no round trip of its own. */
export function currentWaiverGenerationColumn(db: DbExecutor, shopId: string) {
  return sql`(${db
    .select({ materialGeneration: waiverTemplates.materialGeneration })
    .from(waiverTemplates)
    .where(and(eq(waiverTemplates.shopId, shopId), isNull(waiverTemplates.deletedAt)))
    .orderBy(desc(waiverTemplates.version))
    .limit(1)})`
    .mapWith(asInteger)
    .nullable();
}

export type SaveWaiverTemplateResult = {
  template: typeof waiverTemplates.$inferSelect;
  /** False when the text was unchanged and nothing was written. */
  versioned: boolean;
};

/**
 * Save the next version; older ones stay intact. An unchanged body (exact, trimmed) writes nothing, since a new version
 * makes every signature non-current. Materiality is a legal question DiveDay never infers
 * (H-20260730-jurisdiction-waiver-text-medical, H-20260724-current-typed-name-explicit).
 */
export async function recordWaiverTemplate(
  db: AppDb,
  input: SaveWaiverTemplateInput,
): Promise<SaveWaiverTemplateResult> {
  return db.transaction(async (tx) => {
    // Lock the shop row `for no key update` before numbering (CR-015), which also covers the first template;
    // `waivers-templates.postgres.test.ts` races two saves.
    await tx
      .select({ id: shops.id })
      .from(shops)
      .where(eq(shops.id, input.shopId))
      .for("no key update");
    // The whole current row, not just the version numbers: the body is needed
    // for the comparison below, and the highest version is the current one.
    const [current] = await tx
      .select()
      .from(waiverTemplates)
      // By `version`, live rows only, or a deleted body could refuse a real edit.
      .where(and(eq(waiverTemplates.shopId, input.shopId), isNull(waiverTemplates.deletedAt)))
      .orderBy(desc(waiverTemplates.version))
      .limit(1);
    const title = (input.title?.normalize("NFC").trim() || current?.title) ?? DEFAULT_WAIVER_TITLE;
    // Normalize textarea CRLF/CR to LF and Unicode to NFC before comparison.
    // This makes line endings and canonically equivalent pasted text a no-op;
    // it does not infer legal materiality from a textual diff.
    const body = input.body.replace(/\r\n?/g, "\n").normalize("NFC").trim();
    const questions = input.questions ?? current?.questions ?? [];
    // Questions are part of the version: an identical list (deep compare) is no new version.
    if (
      current &&
      current.title === title &&
      current.body === body &&
      shopQuestionsEqual(current.questions, questions)
    ) {
      return { template: current, versioned: false };
    }
    const material = input.material ?? true;
    const nextVersion = (current?.version ?? 0) + 1;
    const materialGeneration = current ? current.materialGeneration + (material ? 1 : 0) : 1;
    const [template] = await tx
      .insert(waiverTemplates)
      .values({
        shopId: input.shopId,
        title,
        body,
        questions,
        version: nextVersion,
        materialGeneration,
      })
      .returning();
    if (!template) throw new Error("recordWaiverTemplate: insert returned no row");
    if (input.actorPersonId) {
      const [actor] = await tx
        .select({ id: people.id })
        .from(people)
        .where(and(eq(people.id, input.actorPersonId), eq(people.shopId, input.shopId)))
        .limit(1);
      if (!actor) throw new Error("waiver materiality actor is not a person of this shop");
      await tx.insert(waiverMaterialityDecisions).values({
        shopId: input.shopId,
        templateId: template.id,
        material,
        actorPersonId: input.actorPersonId,
      });
    }
    return { template, versioned: true };
  });
}

/**
 * Who a new version would re-queue: distinct live people with a standing record (completed, not imported per ADR
 * 20260724-import-waiver-acceptance, current version, inside validity), and how many board soon within
 * `operationalWindow`. Bookings only: crew are outside it (glossary "waiver / release"). `now` is the clock.
 */
export type StandingWaiverExposure = {
  /** Distinct live divers whose current signature a version bump would void. */
  divers: number;
  /** How many of those divers board inside the operational window. */
  boardingSoon: number;
};

export async function standingWaiverExposure(
  db: DbExecutor,
  shopId: string,
  now: Date = nowDate(),
): Promise<StandingWaiverExposure> {
  const [current] = await db
    .select({
      version: waiverTemplates.version,
      materialGeneration: waiverTemplates.materialGeneration,
    })
    .from(waiverTemplates)
    // Same reader shape as `recordWaiverTemplate` above, and for the same reason:
    // a count against a version readiness does not consider current is a
    // number nobody can act on.
    .where(and(eq(waiverTemplates.shopId, shopId), isNull(waiverTemplates.deletedAt)))
    .orderBy(desc(waiverTemplates.version))
    .limit(1);
  if (!current) return { divers: 0, boardingSoon: 0 };
  const candidates = await db
    .select({ record: waiverRecords })
    .from(waiverRecords)
    // Erased people are excluded (`anonymizeDiver` stamps `deleted_at`), but a soft-deleted diver with a live seat
    // still owes a signature: never count fewer than the boat.
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, waiverRecords.personId), isNull(peopleWithRemoved.anonymizedAt)),
    )
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        inArray(waiverRecords.status, ["completed", "medical_review"]),
        isNull(waiverRecords.supersededAt),
        or(isNull(waiverRecords.signatureMethod), ne(waiverRecords.signatureMethod, "imported")),
        eq(waiverRecords.templateGeneration, current.materialGeneration),
      ),
    );
  const standing = [
    ...new Set(
      candidates
        .map(({ record }) => record)
        .filter((record) => isCompletedWaiverCurrent(record, current.materialGeneration, now))
        .map((record) => record.personId),
    ),
  ];
  const window = operationalWindow(now);
  const boarding = await db
    .selectDistinct({ personId: bookings.personId })
    .from(bookings)
    .innerJoin(
      trips,
      and(
        eq(trips.id, bookings.tripId),
        // Re-proved here rather than rested on the person being shop-scoped
        // (CR-007), the way every other reader in `src/db` does it.
        eq(trips.shopId, shopId),
        // A blown-out departure leaves bookings live, so only `scheduled` trips count (as `today-reader.ts`).
        eq(trips.status, "scheduled"),
        gte(trips.startsAt, window.from),
        lte(trips.startsAt, window.to),
      ),
    )
    .where(
      and(eq(bookings.shopId, shopId), seatNotCancelled, inArray(bookings.personId, standing)),
    );
  return { divers: standing.length, boardingSoon: boarding.length };
}

/** The shop's zone from the row, never from a caller, for the guardian age rule. */
export async function shopTimezone(tx: DbExecutor, shopId: string): Promise<string> {
  const [shop] = await tx
    .select({ timezone: shops.timezone })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  if (!shop) throw new Error(`waivers: shop ${shopId} not found`);
  return shop.timezone;
}

/** The questions one version asked, by its id, deleted versions included; a link answers what it was issued under. */
export async function getWaiverTemplateQuestions(
  db: DbExecutor,
  shopId: string,
  templateId: string,
): Promise<ShopQuestion[]> {
  const [row] = await db
    .select({ questions: waiverTemplates.questions })
    .from(waiverTemplates)
    .where(and(eq(waiverTemplates.id, templateId), eq(waiverTemplates.shopId, shopId)))
    .limit(1);
  return row?.questions ?? [];
}

/**
 * A signed record's shop questions for staff: the sealed snapshot, whether its version asked any, and current
 * questions it did not ask (`questionsNotAskedBy`; dive-domain reviews 1 S1, 2 S3). Scoped to shop and diver; a held
 * seat (H-20260724-one-person-per-email) shows none. The caller decides who reads (`canPerson(…, "readShopAnswers")`).
 */
export async function getSignedRecordShopAnswers(
  db: DbExecutor,
  input: { shopId: string; personId: string; recordId: string },
): Promise<{
  shopAnswers: ShopAnswer[] | null;
  identityHeld: boolean;
  erasedAt: Date | null;
  versionAsked: boolean;
  notOnThisRelease: ShopQuestion[];
} | null> {
  const [row] = await db
    .select({
      shopAnswers: waiverRecords.shopAnswers,
      templateId: waiverRecords.templateId,
      anonymizedAt: waiverRecords.anonymizedAt,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
    })
    .from(waiverRecords)
    .leftJoin(
      bookings,
      and(eq(bookings.id, waiverRecords.bookingId), eq(bookings.shopId, waiverRecords.shopId)),
    )
    .where(
      and(
        eq(waiverRecords.id, input.recordId),
        eq(waiverRecords.shopId, input.shopId),
        eq(waiverRecords.personId, input.personId),
        inArray(waiverRecords.status, ["completed", "medical_review"]),
      ),
    )
    .limit(1);
  if (!row) return null;
  const identityHeld = Boolean(row.identityUnconfirmedAt);
  const signedVersion = await getWaiverTemplateQuestions(db, input.shopId, row.templateId);
  const current = await getCurrentWaiverTemplate(db, input.shopId);
  return {
    shopAnswers: identityHeld ? null : row.shopAnswers,
    identityHeld,
    erasedAt: row.anonymizedAt,
    versionAsked: signedVersion.length > 0,
    notOnThisRelease: questionsNotAskedBy(signedVersion, current?.questions ?? []),
  };
}
