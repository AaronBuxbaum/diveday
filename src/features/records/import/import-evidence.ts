import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  bookings,
  cards,
  importedPaymentHistory,
  internalNotes,
  priorVisits,
  rentalFitProfiles,
  waiverRecords,
} from "@/db/schema/index";
import { recordSignedWaiver } from "@/db/waivers/waiver-records";
import type { getCurrentWaiverTemplate } from "@/db/waivers/waivers";
import { NOTHING_RENTED } from "@/lib/gear/rentals";
import { type PreparedRow, parseImportedMoney } from "@/lib/records/import";
import { calendarDateToUtcMidnight } from "@/lib/time/calendar-date";
import { isCompletedWaiverCurrent, isUnclearedReferral } from "@/lib/waivers/waivers";
import type { DeclinedSizeNote, ImportSummary } from "./store";

export const cardKey = (agency: string, identifier: string) =>
  `${agency}:${identifier.toLowerCase()}`;
/** Mirrors the specialty table's unique index, which includes the specialty. */
export const specialtyKey = (agency: string, specialty: string, identifier: string) =>
  `${agency}:${specialty}:${identifier.toLowerCase()}`;

function hasSize(row: PreparedRow): boolean {
  const { bcdSize, wetsuitSize, bootSize, finSize } = row.sizes;
  return Boolean(bcdSize || wetsuitSize || bootSize || finSize);
}

/**
 * Everything a row contributes to a diver who already exists: a prior visit,
 * rental sizes, cards, and a claimed waiver acceptance. Shared by the row that
 * created the diver and by every later `merge` row for the same diver — which is
 * what lets a one-row-per-card certification export bring in a diver's second
 * and third cards instead of discarding them as duplicate people, and a
 * one-row-per-booking export bring in a regular's whole history.
 *
 * Each card insert is conflict-tolerant. The `seen*` maps close the common case
 * before the write, but a staffer entering a card by hand mid-import, or a
 * `lower()` that JS and Postgres read differently, would otherwise raise an
 * unhandled unique violation — and on real Postgres a failed statement aborts
 * the whole enclosing transaction, losing a 5,000-row migration to one row
 * (`security-reviewer` finding; `people` above takes the same care).
 */
export async function writeEvidence(
  tx: Parameters<Parameters<AppDb["transaction"]>[0]>[0],
  ctx: {
    row: PreparedRow;
    personId: string;
    shopId: string;
    now: Date;
    summary: ImportSummary;
    seenCerts: Map<string, string>;
    seenSpecialty: Map<string, string>;
    seenNitrox: Map<string, string>;
    template: Awaited<ReturnType<typeof getCurrentWaiverTemplate>> | null;
    importedByPersonId: string;
    shopCurrency: string;
    /** The shop's own language, for the one line this writer stores itself. */
    locale: string;
    declinedSizeNote: DeclinedSizeNote;
  },
): Promise<void> {
  const {
    row,
    personId,
    shopId,
    now,
    summary,
    template,
    importedByPersonId,
    shopCurrency,
    locale,
    declinedSizeNote,
  } = ctx;

  if (row.visit) {
    // Inert history, not an operational record (ADR 20260725-import-prior-visits):
    // this writes `prior_visits` and nothing else — no trip, no booking, no
    // order, no roll call. `onConflictDoNothing` against
    // prior_visits_shop_person_dedupe_unique is what makes re-running the same
    // bookings export safe; an owner re-imports as their roster grows, and
    // doubling a diver's history is a number staff would read and believe.
    // Conflict-tolerant rather than pre-checked for the same reason the card
    // writes are: on real Postgres a raised unique violation aborts the whole
    // enclosing transaction, losing the entire migration to one duplicated row.
    const inserted = await tx
      .insert(priorVisits)
      .values({
        shopId,
        personId,
        visitedOn: row.visit.visitedOn,
        title: row.visit.title,
        statusLabel: row.visit.statusLabel,
        amountLabel: row.visit.amountLabel,
        sourceLabel: row.visit.sourceLabel,
        sourceReference: row.visit.sourceReference,
        dedupeKey: row.visit.dedupeKey,
        importedAt: now,
      })
      .onConflictDoNothing({
        target: [priorVisits.shopId, priorVisits.personId, priorVisits.dedupeKey],
      })
      .returning({ id: priorVisits.id });
    if (inserted.length > 0) summary.visitsAdded += 1;
    else summary.visitsSkippedExisting += 1;
  }

  if (row.paymentHistory) {
    // Imported financial evidence can be useful in an aggregate, but only the
    // pure parser decides whether an amount/currency pair exists. A source row
    // with an ambiguous amount is still retained and rendered in Orders; its
    // amountCents stays null, making accidental report inclusion impossible.
    const normalizedMoney = parseImportedMoney(
      row.paymentHistory.amountLabel,
      row.paymentHistory.currencyLabel,
      shopCurrency,
    );
    const inserted = await tx
      .insert(importedPaymentHistory)
      .values({
        shopId,
        personId,
        occurredOn: row.paymentHistory.occurredOn,
        direction: row.paymentHistory.direction,
        title: row.paymentHistory.title,
        statusLabel: row.paymentHistory.statusLabel,
        amountLabel: row.paymentHistory.amountLabel,
        amountCents: normalizedMoney?.amountCents ?? null,
        currency: normalizedMoney?.currency ?? null,
        paymentReference: row.paymentHistory.paymentReference,
        receiptReference: row.paymentHistory.receiptReference,
        receiptDocumentUrl: row.paymentHistory.receiptDocumentUrl,
        sourceLabel: row.paymentHistory.sourceLabel,
        sourceReference: row.paymentHistory.sourceReference,
        stripeReference: row.paymentHistory.stripeReference,
        dedupeKey: row.paymentHistory.dedupeKey,
        importedAt: now,
      })
      .onConflictDoNothing({
        target: [
          importedPaymentHistory.shopId,
          importedPaymentHistory.personId,
          importedPaymentHistory.dedupeKey,
        ],
      })
      .returning({ id: importedPaymentHistory.id });
    if (inserted.length > 0) summary.paymentHistoryAdded += 1;
    else summary.paymentHistorySkippedExisting += 1;
  }

  if (hasSize(row)) {
    // A living preference, upserted — never versioned. Only the sizes the
    // import actually carries are set, so importing a BCD size can't wipe a
    // wetsuit size already on file; an existing profile's rents-flags stay.
    const sizeSet = {
      ...(row.sizes.bcdSize ? { bcdSize: row.sizes.bcdSize } : {}),
      ...(row.sizes.wetsuitSize ? { wetsuitSize: row.sizes.wetsuitSize } : {}),
      ...(row.sizes.bootSize ? { bootSize: row.sizes.bootSize } : {}),
      ...(row.sizes.finSize ? { finSize: row.sizes.finSize } : {}),
      // A size arriving from the shop's old system *is* a stated fit — this is
      // the column that separates a real fit from a row holding only the
      // diver's note (schema.ts, `rental_fit_profiles.fit_stated_at`). Without
      // it every imported diver would land as "nobody asked" and drop off the
      // packing list, which is the opposite of what an import is for.
      fitStatedAt: now,
    };
    await tx
      .insert(rentalFitProfiles)
      // **A new profile claims nothing**, and only on the insert path — the
      // same rule as every other writer, reached through the importer.
      //
      // Five of the eleven `rents_*` columns were `not null default true` when
      // this landed, so a row created here with sizes and no flags stated a fit
      // claiming a BCD, a regulator, a wetsuit, a mask, fins and weights — for
      // up to 20,000 divers in one action, at a shop whose catalog may hold
      // none of them, and the packing-list reader applies no catalog filter.
      // Those defaults are `false` now, so this spread no longer
      // has a default to beat. It stays because it is a *claim*: a file carries
      // none about which pieces a diver wants — a size column says what fits,
      // not what they asked for — and saying so out loud is the same reading
      // `registerDiverAtShop` takes of the counter's QR form
      // (`src/features/people/self-registration.ts`).
      //
      // `set:` deliberately keeps only the sizes, so a diver's real stated fit
      // is never rewritten by a re-import.
      .values({ shopId, personId, ...NOTHING_RENTED, ...sizeSet })
      .onConflictDoUpdate({
        target: [rentalFitProfiles.shopId, rentalFitProfiles.personId],
        set: sizeSet,
      });
  }

  /** Counts a card whose number is already live, honestly about *whose* it is. */
  const countSkipped = (holder: string, family: "card" | "specialty" | "nitrox") => {
    if (holder === personId) {
      if (family === "card") summary.cardsSkippedExisting += 1;
      else if (family === "specialty") summary.specialtySkippedExisting += 1;
      else summary.nitroxSkippedExisting += 1;
      return;
    }
    // A different diver in this shop holds that number. The card is not written
    // (the unique index forbids it), and calling that "already on file" would
    // tell the owner this diver is carded when they are not.
    summary.cardsHeldByAnotherDiver += 1;
  };

  if (row.cert) {
    const key = cardKey(row.cert.agency, row.cert.identifier);
    const holder = ctx.seenCerts.get(key);
    if (holder !== undefined) {
      countSkipped(holder, "card");
    } else {
      ctx.seenCerts.set(key, personId);
      // Imported cards land `verified` and flagged imported (`importedAt`),
      // with `reviewedAt` left null so the diver UI surfaces a one-tap staff
      // confirm (ADR 20260724-import-verified-cards). DiveDay trusts a card
      // the shop's own system already checked — unless the row itself says
      // otherwise, in which case `prepare` already downgraded it to `pending`.
      const inserted = await tx
        .insert(cards)
        .values({
          shopId,
          personId,
          kind: "level",
          agency: row.cert.agency,
          level: row.cert.level,
          identifier: row.cert.identifier,
          status: row.cert.status,
          // Flagged imported either way: provenance is a fact about where the
          // card came from, independent of whether we trusted it on arrival.
          importedAt: now,
          importedFromLabel: row.cert.sourceLabel,
        })
        .onConflictDoNothing()
        .returning({ id: cards.id });
      if (inserted.length > 0) summary.cardsAdded += 1;
      else summary.cardsSkippedExisting += 1;
    }
  }

  for (const card of row.specialties) {
    const key = specialtyKey(card.agency, card.specialty, card.identifier);
    const holder = ctx.seenSpecialty.get(key);
    if (holder !== undefined) {
      countSkipped(holder, "specialty");
      continue;
    }
    ctx.seenSpecialty.set(key, personId);
    // Verified and flagged imported, like a level card — but the specialty gate
    // itself stays shut until a staffer taps confirm and stamps `reviewedAt`
    // (ADR 20260725-import-specialty-cards). That hold lives in
    // `specialtyBlocker` (src/lib/boarding/readiness/), which is where every specialty
    // requirement is evaluated; nothing here needs to weaken the status to
    // express it, and weakening it would lose the fact that the prior system did
    // check this card.
    const inserted = await tx
      .insert(cards)
      .values({
        shopId,
        personId,
        kind: "specialty",
        agency: card.agency,
        specialty: card.specialty,
        identifier: card.identifier,
        status: card.status,
        importedAt: now,
        importedFromLabel: card.sourceLabel,
      })
      .onConflictDoNothing()
      .returning({ id: cards.id });
    if (inserted.length > 0) summary.specialtyAdded += 1;
    else summary.specialtySkippedExisting += 1;
  }

  if (row.nitrox) {
    const key = cardKey(row.nitrox.agency, row.nitrox.identifier);
    const holder = ctx.seenNitrox.get(key);
    if (holder !== undefined) {
      countSkipped(holder, "nitrox");
    } else {
      ctx.seenNitrox.set(key, personId);
      // Verified and flagged imported, same posture as a level card. A
      // verified nitrox card authorizes enriched-air requests; the imported
      // marker keeps it distinguishable and fills are re-checked at fill time.
      const inserted = await tx
        .insert(cards)
        .values({
          shopId,
          personId,
          kind: "nitrox",
          agency: row.nitrox.agency,
          identifier: row.nitrox.identifier,
          status: row.nitrox.status,
          importedAt: now,
          importedFromLabel: row.nitrox.sourceLabel,
        })
        .onConflictDoNothing()
        .returning({ id: cards.id });
      if (inserted.length > 0) summary.nitroxAdded += 1;
      else summary.nitroxSkippedExisting += 1;
    }
  }

  // Trusted acceptance (ADR 20260724-import-waiver-acceptance): only when
  // the row claimed one, the shop has a template to snapshot, and the
  // diver has no *current* evidence already — an import must never
  // disturb or duplicate evidence already on file, the same rule the
  // cert/nitrox blocks above follow. A live medical_review hold always
  // wins regardless of age: it is an unresolved referral block, and an
  // import must never be able to silently out-date it with a newer-dated
  // "clean" record (effectiveWaiverForBooking picks whichever of a hold
  // and a clean signature is more recent, so an import naively treated as
  // "already current" or freely insertable could otherwise clear a diver
  // who currently has a pending physician review). A *stale, expired*
  // completed record does not block the import — the diver already needs
  // a fresh signature per the shop's own currency rule, so a row with a
  // more current claim should fill that gap, not be silently dropped.
  //
  // **Superseding never ends a hold** (glossary: Medical hold):
  // a refusal the owner retired, or a referral a rider's fresh link moved off
  // its seat, still outranks every signature older than it, so an uncleared
  // referral blocks the import superseded or not. A superseded record counts
  // only from the signer's own seat or no seat, the rule
  // `listSignedWaiversByPerson` reads the diver's evidence by.
  if (row.waiver) {
    if (!template) {
      summary.waiversSkippedNoTemplate += 1;
    } else {
      const existingRecords = await tx
        .select({ record: waiverRecords })
        .from(waiverRecords)
        .leftJoin(
          bookings,
          and(eq(bookings.id, waiverRecords.bookingId), eq(bookings.shopId, waiverRecords.shopId)),
        )
        .where(
          and(
            eq(waiverRecords.shopId, shopId),
            eq(waiverRecords.personId, personId),
            inArray(waiverRecords.status, ["completed", "medical_review"]),
            or(
              isNull(waiverRecords.supersededAt),
              isNull(waiverRecords.bookingId),
              eq(bookings.personId, waiverRecords.personId),
            ),
          ),
        )
        .then((rows) => rows.map((joined) => joined.record));
      const liveRecords = existingRecords.filter((r) => !r.supersededAt);
      const hasActiveHold = existingRecords.some(isUnclearedReferral);
      const hasCurrentCompleted = liveRecords.some(
        (r) =>
          r.status === "completed" && isCompletedWaiverCurrent(r, template.materialGeneration, now),
      );
      if (hasActiveHold) {
        summary.waiversSkippedMedicalHold += 1;
      } else if (hasCurrentCompleted) {
        summary.waiversSkippedExisting += 1;
      } else {
        const signedAt = row.waiver.signedAt ? calendarDateToUtcMidnight(row.waiver.signedAt) : now;
        await recordSignedWaiver(tx, shopId, {
          bookingId: null,
          personId,
          templateId: template.id,
          templateTitle: template.title,
          templateVersion: template.version,
          templateGeneration: template.materialGeneration,
          templateBody: template.body,
          status: "completed",
          signedName: row.fullName,
          signatureMethod: "imported",
          recordedByPersonId: importedByPersonId,
          consentedAt: signedAt,
          signedAt,
          medicalReviewRequired: false,
          completedAt: now,
          importedFromLabel: row.waiver.sourceLabel,
          importSourceDocumentUrl: row.waiver.documentUrl,
          importSourceMedicalDocumentUrl: row.waiver.medicalDocumentUrl,
        });
        summary.waiversAdded += 1;
      }
    }
  }

  if (row.notes && row.notes.trim().length > 0) {
    if (await writeImportedNote(tx, { shopId, personId, importedByPersonId, now }, row.notes)) {
      summary.notesAdded += 1;
    }
  }

  /**
   * **A declined size becomes a staff note, not a rental-fit note.**
   *
   * `rental_fit_profiles.note` is the diver's own words to the crew: it is
   * diver-visible and diver-editable on their gear form (`recordRentalFitNote`). A prior shop's
   * staff shorthand there is words put in the
   * diver's mouth that the diver can then delete. `internal_notes` is the
   * staff-side record, shared across the diver record and the live boat
   * manifest — which is exactly where "prefers 5mm not 3mm" belongs and where
   * somebody will meet it at the counter.
   */
  for (const declined of row.declinedSizes) {
    const body = declinedSizeNote(locale, declined.kind, declined.value);
    if (await writeImportedNote(tx, { shopId, personId, importedByPersonId, now }, body)) {
      summary.sizesDeclined += 1;
    }
  }
}

/**
 * One staff note on a diver, written once. Re-running the same file must not
 * stack a second copy of a line somebody has already read, which is why the
 * body itself is the key — an imported note carries no source id to match on.
 */
async function writeImportedNote(
  tx: Parameters<Parameters<AppDb["transaction"]>[0]>[0],
  ctx: { shopId: string; personId: string; importedByPersonId: string; now: Date },
  raw: string,
): Promise<boolean> {
  const body = raw.trim();
  if (!body) return false;
  const existing = await tx
    .select({ id: internalNotes.id })
    .from(internalNotes)
    .where(
      and(
        eq(internalNotes.shopId, ctx.shopId),
        eq(internalNotes.personId, ctx.personId),
        isNull(internalNotes.bookingId),
        isNull(internalNotes.deletedAt),
        eq(internalNotes.body, body),
      ),
    )
    .limit(1);
  if (existing.length > 0) return false;
  await tx.insert(internalNotes).values({
    shopId: ctx.shopId,
    personId: ctx.personId,
    bookingId: null,
    body,
    createdByPersonId: ctx.importedByPersonId,
    createdAt: ctx.now,
  });
  return true;
}
