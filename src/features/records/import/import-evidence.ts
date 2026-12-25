import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { AppTransaction } from "@/db/client";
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
import type { CalendarDate } from "@/lib/time/calendar-date";
import { wallTimeToUtc } from "@/lib/time/zoned";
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

type EvidenceContext = {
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
  shopTimezone: string;
  locale: string;
  declinedSizeNote: DeclinedSizeNote;
};

async function writeVisit(tx: AppTransaction, ctx: EvidenceContext) {
  const { row, personId, shopId, now, summary } = ctx;
  if (row.visit) {
    // Inert history only (ADR 20260725-import-prior-visits). `onConflictDoNothing` makes re-running the same
    // export safe; doubled history is a number staff would believe.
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
}

async function writePaymentHistory(tx: AppTransaction, ctx: EvidenceContext) {
  const { row, personId, shopId, now, summary, shopCurrency } = ctx;
  if (row.paymentHistory) {
    // Only the pure parser decides an amount exists; an ambiguous one stays null and out of reports.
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
}

async function writeRentalSizes(tx: AppTransaction, ctx: EvidenceContext) {
  const { row, personId, shopId, now } = ctx;
  if (hasSize(row)) {
    // Upserted, never versioned; only the sizes the file carries are set.
    const sizeSet = {
      ...(row.sizes.bcdSize ? { bcdSize: row.sizes.bcdSize } : {}),
      ...(row.sizes.wetsuitSize ? { wetsuitSize: row.sizes.wetsuitSize } : {}),
      ...(row.sizes.bootSize ? { bootSize: row.sizes.bootSize } : {}),
      ...(row.sizes.finSize ? { finSize: row.sizes.finSize } : {}),
      // An imported size is a stated fit (`fit_stated_at`), or the diver drops off the packing list.
      fitStatedAt: now,
    };
    await tx
      .insert(rentalFitProfiles)
      // A new profile claims no rented pieces: a size says what fits, not what was asked for (as
      // `registerDiverAtShop`). `set:` keeps only sizes, so a re-import never rewrites a stated fit.
      .values({ shopId, personId, ...NOTHING_RENTED, ...sizeSet })
      .onConflictDoUpdate({
        target: [rentalFitProfiles.shopId, rentalFitProfiles.personId],
        set: sizeSet,
      });
  }
}

async function writeCards(tx: AppTransaction, ctx: EvidenceContext) {
  const { row, personId, shopId, now, summary } = ctx;
  const countSkipped = (holder: string, family: "card" | "specialty" | "nitrox") => {
    if (holder === personId) {
      if (family === "card") summary.cardsSkippedExisting += 1;
      else if (family === "specialty") summary.specialtySkippedExisting += 1;
      else summary.nitroxSkippedExisting += 1;
      return;
    }
    // Another diver holds that number: not written, and never reported as "already on file".
    summary.cardsHeldByAnotherDiver += 1;
  };

  if (row.cert) {
    const key = cardKey(row.cert.agency, row.cert.identifier);
    const holder = ctx.seenCerts.get(key);
    if (holder !== undefined) {
      countSkipped(holder, "card");
    } else {
      ctx.seenCerts.set(key, personId);
      // Imported cards land `verified`, flagged imported, `reviewedAt` null for a one-tap confirm
      // (ADR 20260724-import-verified-cards); `prepare` downgrades a row that says otherwise.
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
          // Provenance, independent of trust on arrival.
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
    // The specialty gate stays shut until a staffer confirms (ADR 20260725-import-specialty-cards); that hold
    // lives in `specialtyBlocker`, not in a weakened status.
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
      // A verified nitrox card authorizes requests; fills are re-checked at fill time.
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
}

async function writeWaiver(tx: AppTransaction, ctx: EvidenceContext) {
  const { row, personId, shopId, now, summary, template, importedByPersonId, shopTimezone } = ctx;
  // Trusted acceptance (ADR 20260724-import-waiver-acceptance): only when claimed, with a template, and no
  // current evidence on file. A live medical hold always wins, so an import can never out-date a pending
  // referral; an expired completed record does not block. Superseding never ends a hold.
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
      const hasCurrentCompleted = liveRecords.some((r) =>
        isCompletedWaiverCurrent(r, template.materialGeneration, now),
      );
      if (hasActiveHold) {
        summary.waiversSkippedMedicalHold += 1;
      } else if (hasCurrentCompleted) {
        summary.waiversSkippedExisting += 1;
      } else {
        const signedAt = row.waiver.signedAt
          ? paperDateAtNoonInShopZone(row.waiver.signedAt, shopTimezone)
          : now;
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
}

/**
 * Everything a row contributes to an existing diver, shared by the creating row and later `merge` rows
 * (one row per card or per booking). Each insert is conflict-tolerant: on Postgres a unique violation
 * aborts the whole import transaction.
 */
export async function writeEvidence(tx: AppTransaction, ctx: EvidenceContext): Promise<void> {
  const { row, personId, shopId, now, summary, importedByPersonId, locale, declinedSizeNote } = ctx;

  if (row.visit) await writeVisit(tx, ctx);
  if (row.paymentHistory) await writePaymentHistory(tx, ctx);
  if (hasSize(row)) await writeRentalSizes(tx, ctx);
  await writeCards(tx, ctx);
  await writeWaiver(tx, ctx);

  if (row.notes && row.notes.trim().length > 0) {
    if (await writeImportedNote(tx, { shopId, personId, importedByPersonId, now }, row.notes)) {
      summary.notesAdded += 1;
    }
  }

  /** A declined size becomes a staff note: `rental_fit_profiles.note` is the diver's own, editable words. */
  for (const declined of row.declinedSizes) {
    const body = declinedSizeNote(locale, declined.kind, declined.value);
    if (await writeImportedNote(tx, { shopId, personId, importedByPersonId, now }, body)) {
      summary.sizesDeclined += 1;
    }
  }
}

function paperDateAtNoonInShopZone(date: CalendarDate, timeZone: string): Date {
  const [year = Number.NaN, month = Number.NaN, day = Number.NaN] = date.split("-").map(Number);
  return wallTimeToUtc({ year, month, day, hour: 12, minute: 0 }, timeZone);
}

/** The body is the key: re-running the file must not stack a second copy. */
async function writeImportedNote(
  tx: AppTransaction,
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
