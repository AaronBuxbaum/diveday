/**
 * Applies a prepared contact import to one shop (ADR 20260723-contact-importer); src/lib/records/import/
 * already decided what is safe. Cards land verified and flagged; a live card number is never disturbed;
 * people match by email; an imported waiver never overrides current evidence; past bookings are inert
 * `prior_visits`; payment evidence is only `imported_payment_history`. Scoped by the session's shop, one
 * transaction, documents fetched beforehand.
 */

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { specialtyCardSpecialty } from "@/db/certifications/card-columns";
import type { AppDb, AppTransaction } from "@/db/client";
import { contactReplaced, revokeLinksSentToOldContact } from "@/db/people/contact-change";
import { createPerson } from "@/db/people/people";
import { freshEachTurn, violatesUniqueIndex } from "@/db/platform/query-helpers";
import { cards, includingRemoved, people, peopleWithRemoved, shops } from "@/db/schema/index";
import { getCurrentWaiverTemplate } from "@/db/waivers/waivers";
import { ingestImageUrl } from "@/features/platform/storage";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { phoneForStorage } from "@/lib/people/phone";
import {
  storeImportReceiptDocument,
  storeImportWaiverDocument,
} from "@/lib/platform/storage/index";
import type { PreparedImport, PreparedRow } from "@/lib/records/import";
import { importIdentityConflicts, sameImportIdentity } from "@/lib/records/import-identity";
import { nowDate } from "@/lib/time/clock";
import type { RentalItemKind } from "@/lib/trips/dive-prep";
import { cardKey, specialtyKey, writeEvidence } from "./import-evidence";

export type ImportSummary = {
  peopleCreated: number;
  peopleUpdated: number;
  rowsMerged: number;
  cardsAdded: number;
  cardsSkippedExisting: number;
  specialtyAdded: number;
  specialtySkippedExisting: number;
  /** Live on a different diver: never reported as "already on file". */
  cardsHeldByAnotherDiver: number;
  nitroxAdded: number;
  nitroxSkippedExisting: number;
  waiversAdded: number;
  waiversSkippedExisting: number;
  /** Never folded into `waiversSkippedExisting`: the dock holds this diver as Blocked. */
  waiversSkippedMedicalHold: number;
  waiversSkippedNoTemplate: number;
  waiverDocumentsFailed: number;
  receiptDocumentsFailed: number;
  visitsAdded: number;
  visitsSkippedExisting: number;
  paymentHistoryAdded: number;
  paymentHistorySkippedExisting: number;
  notesAdded: number;
  /** Counted on the result screen: per-row warnings are easy to miss in a large preview. */
  sizesDeclined: number;
  rowsSkipped: number;
  identityConflicts?: number;
};

/** Up to 20,000 rows with three URLs each: bounded server-side, not a per-shop rate limit. */
const DOCUMENT_FETCH_CONCURRENCY = 6;

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  const itemsToWork = items.entries();
  async function run() {
    for (const [index, item] of itemsToWork) {
      results[index] = await worker(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => run()));
  return results;
}

/**
 * Fetch and re-store each document through the SSRF-safe ingest (`src/features/platform/storage/ingest-url.ts`)
 * before anything is written, outside the transaction. A failed fetch drops that document only.
 */
async function resolveImportDocuments(rows: readonly PreparedRow[]): Promise<{
  rows: PreparedRow[];
  waiverDocumentsFailed: number;
  receiptDocumentsFailed: number;
}> {
  type DocField = "documentUrl" | "medicalDocumentUrl" | "receiptDocumentUrl";
  const tasks: { rowIndex: number; field: DocField; url: string }[] = [];
  rows.forEach((row, rowIndex) => {
    if (row.waiver?.documentUrl) {
      tasks.push({ rowIndex, field: "documentUrl", url: row.waiver.documentUrl });
    }
    if (row.waiver?.medicalDocumentUrl) {
      tasks.push({ rowIndex, field: "medicalDocumentUrl", url: row.waiver.medicalDocumentUrl });
    }
    if (row.paymentHistory?.receiptDocumentUrl) {
      tasks.push({
        rowIndex,
        field: "receiptDocumentUrl",
        url: row.paymentHistory.receiptDocumentUrl,
      });
    }
  });
  if (tasks.length === 0) {
    return { rows: [...rows], waiverDocumentsFailed: 0, receiptDocumentsFailed: 0 };
  }

  let waiverDocumentsFailed = 0;
  let receiptDocumentsFailed = 0;
  const resolved = await mapWithConcurrency(tasks, DOCUMENT_FETCH_CONCURRENCY, async (task) => {
    const result = await ingestImageUrl(task.url, (upload) =>
      task.field === "receiptDocumentUrl"
        ? storeImportReceiptDocument(upload)
        : storeImportWaiverDocument(upload),
    );
    if (result.status === "stored" || result.status === "unchanged") return result.url;
    if (task.field === "receiptDocumentUrl") receiptDocumentsFailed += 1;
    else waiverDocumentsFailed += 1;
    return null;
  });

  const patchesByRow = new Map<number, Partial<Record<DocField, string | null>>>();
  tasks.forEach((task, i) => {
    const patch = patchesByRow.get(task.rowIndex) ?? {};
    patch[task.field] = resolved[i];
    patchesByRow.set(task.rowIndex, patch);
  });

  const rowsOut = rows.map((row, rowIndex) => {
    const patch = patchesByRow.get(rowIndex);
    if (!patch) return row;
    const { receiptDocumentUrl, ...waiverPatch } = patch;
    return {
      ...row,
      ...(row.waiver && Object.keys(waiverPatch).length > 0
        ? { waiver: { ...row.waiver, ...waiverPatch } }
        : {}),
      ...(row.paymentHistory && receiptDocumentUrl !== undefined
        ? {
            paymentHistory: {
              ...row.paymentHistory,
              receiptDocumentUrl,
            },
          }
        : {}),
    };
  });
  return { rows: rowsOut, waiverDocumentsFailed, receiptDocumentsFailed };
}

function fillBlank(column: AnyPgColumn, value: string) {
  return sql`coalesce(nullif(btrim(${column}), ''), ${value})`;
}

function emptyImportSummary(
  prepared: PreparedImport,
  preparedRows: PreparedImport["rows"],
): ImportSummary {
  return {
    peopleCreated: 0,
    peopleUpdated: 0,
    rowsMerged: 0,
    cardsAdded: 0,
    cardsSkippedExisting: 0,
    specialtyAdded: 0,
    specialtySkippedExisting: 0,
    cardsHeldByAnotherDiver: 0,
    nitroxAdded: 0,
    nitroxSkippedExisting: 0,
    waiversAdded: 0,
    waiversSkippedExisting: 0,
    waiversSkippedMedicalHold: 0,
    waiversSkippedNoTemplate: 0,
    waiverDocumentsFailed: 0,
    receiptDocumentsFailed: 0,
    visitsAdded: 0,
    visitsSkippedExisting: 0,
    paymentHistoryAdded: 0,
    paymentHistorySkippedExisting: 0,
    notesAdded: 0,
    sizesDeclined: 0,
    rowsSkipped: prepared.rows.length - preparedRows.length,
    identityConflicts: prepared.rows.filter((row) =>
      row.issues.some((issue) => issue.code === "manual_identity_conflict"),
    ).length,
  };
}

type ImportRows = Awaited<ReturnType<typeof resolveImportDocuments>>["rows"];

/** The divers already on file for these rows, locked, with the emails the import must leave alone. */
async function matchImportPeople(tx: AppTransaction, shopId: string, rows: ImportRows) {
  // Matched by email, so a re-import updates rather than duplicates.
  const emails = [...new Set(rows.map((row) => row.email).filter((v) => v !== null))];
  const existingPeople = emails.length
    ? await tx
        .select({ id: people.id, email: people.email })
        .from(people)
        .where(and(eq(people.shopId, shopId), inArray(people.email, emails)))
    : [];
  // Hold the one-tap planner's person locks, in stable order, for the whole import.
  const lockedPeople = existingPeople.length
    ? await tx
        .select({
          id: peopleWithRemoved.id,
          email: peopleWithRemoved.email,
          fullName: peopleWithRemoved.fullName,
        })
        .from(peopleWithRemoved)
        .where(
          and(
            eq(peopleWithRemoved.shopId, shopId),
            isNull(peopleWithRemoved.deletedAt),
            inArray(
              peopleWithRemoved.id,
              existingPeople.map((person) => person.id),
            ),
          ),
        )
        .orderBy(asc(peopleWithRemoved.id))
        .for("no key update")
    : [];
  const identityConflicts = importIdentityConflicts(rows, lockedPeople);
  const lockedEmails = new Map(lockedPeople.map((person) => [person.id, person.email]));
  // An erasure or removal may commit while the lock waits: skip that match entirely.
  const unavailableEmails = new Set(
    existingPeople.flatMap((person) =>
      person.email && lockedEmails.get(person.id) !== person.email ? [person.email] : [],
    ),
  );
  const personIdByEmail = new Map(
    existingPeople.flatMap((p) => (p.email ? [[p.email, p.id] as const] : [])),
  );
  return { identityConflicts, unavailableEmails, personIdByEmail };
}

async function liveCardHolders(tx: AppTransaction, shopId: string) {
  // Never touch a card on file. Each map is keyed like its unique index and carries the holder, so
  // "already on this diver" and "live on another diver" stay apart.
  const liveCerts = await tx
    .select({
      agency: cards.agency,
      identifier: cards.identifier,
      personId: cards.personId,
    })
    .from(cards)
    .where(and(eq(cards.shopId, shopId), eq(cards.kind, "level"), isNull(cards.deletedAt)));
  // A numberless row drops out of the dedupe map rather than keying on "".
  const seenCerts = new Map(
    liveCerts.flatMap(({ identifier, ...c }) =>
      identifier === null ? [] : [[cardKey(c.agency, identifier), c.personId]],
    ),
  );

  // Keyed on the specialty too, like its unique index: one number carries a diver's Deep and Wreck cards.
  const liveSpecialty = await tx
    .select({
      agency: cards.agency,
      specialty: specialtyCardSpecialty,
      identifier: cards.identifier,
      personId: cards.personId,
    })
    .from(cards)
    .where(and(eq(cards.shopId, shopId), eq(cards.kind, "specialty"), isNull(cards.deletedAt)));
  // A numberless row is no duplicate of a numbered one.
  const seenSpecialty = new Map(
    liveSpecialty.flatMap(({ identifier, ...c }) =>
      identifier === null ? [] : [[specialtyKey(c.agency, c.specialty, identifier), c.personId]],
    ),
  );

  const liveNitrox = await tx
    .select({
      agency: cards.agency,
      identifier: cards.identifier,
      personId: cards.personId,
    })
    .from(cards)
    .where(and(eq(cards.shopId, shopId), eq(cards.kind, "nitrox"), isNull(cards.deletedAt)));
  const seenNitrox = new Map(
    liveNitrox.flatMap(({ identifier, ...c }) =>
      identifier === null ? [] : [[cardKey(c.agency, identifier), c.personId]],
    ),
  );
  return { seenCerts, seenSpecialty, seenNitrox };
}

async function updateImportedContact(
  tx: AppTransaction,
  input: {
    shopId: string;
    id: string;
    row: ImportRows[number];
    phone: ReturnType<typeof phoneForStorage>;
    assistedContact: Set<string>;
    now: Date;
  },
) {
  const { shopId, id, row, phone, assistedContact, now } = input;
  const [before] = phone
    ? await freshEachTurn(
        tx
          .select({ phone: peopleWithRemoved.phone })
          .from(includingRemoved(peopleWithRemoved))
          .where(and(eq(peopleWithRemoved.id, id), eq(peopleWithRemoved.shopId, shopId)))
          .limit(1),
      )
    : [];
  await tx
    .update(peopleWithRemoved)
    .set({
      fullName: row.fullName,
      ...(phone ? { phone } : {}),
      ...(row.dateOfBirth ? { dateOfBirth: row.dateOfBirth } : {}),
      ...(row.emergencyContactName
        ? {
            emergencyContactName: assistedContact.has("emergency_contact_name")
              ? fillBlank(peopleWithRemoved.emergencyContactName, row.emergencyContactName)
              : row.emergencyContactName,
          }
        : {}),
      ...(row.emergencyContactPhone
        ? {
            emergencyContactPhone: assistedContact.has("emergency_contact_phone")
              ? fillBlank(peopleWithRemoved.emergencyContactPhone, row.emergencyContactPhone)
              : row.emergencyContactPhone,
          }
        : {}),
      ...(row.diveInsurance ? { diveInsurance: row.diveInsurance } : {}),
    })
    .where(and(eq(peopleWithRemoved.id, id), eq(peopleWithRemoved.shopId, shopId)));
  // A replaced phone takes the links texted to the old number, as a staff edit does.
  if (before && contactReplaced({ email: null, phone: before.phone }, { email: null, phone })) {
    await revokeLinksSentToOldContact(tx, { shopId, personId: id, now });
  }
}

/** Worded by the caller: `src/db` returns codes. */
export type DeclinedSizeNote = (
  locale: string | null | undefined,
  kind: RentalItemKind,
  value: string,
) => string;

/** Returns the per-family tally the UI reports verbatim. */
export async function commitContactImport(
  db: AppDb,
  shopId: string,
  prepared: PreparedImport,
  importedByPersonId: string,
  declinedSizeNote: DeclinedSizeNote,
): Promise<ImportSummary> {
  // `merge` rows are a diver's further cards (ADR 20260725-import-specialty-cards).
  const preparedRows = prepared.rows.filter((row) => row.action !== "skip");
  // An assisted column fills a missing contact, never replaces one (ADR 20261018-claude-assists).
  const assistedContact = new Set(
    prepared.mapping.filter((entry) => entry.assisted).map((entry) => entry.field),
  );
  const summary = emptyImportSummary(prepared, preparedRows);
  if (preparedRows.length === 0) return summary;

  const [shop] = await db
    .select({
      currency: shops.currency,
      country: shops.addressCountry,
      timezone: shops.timezone,
      // No reader is in front of the note, so the shop's default language.
      defaultLocale: shops.defaultLocale,
    })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  const { rows, waiverDocumentsFailed, receiptDocumentsFailed } =
    await resolveImportDocuments(preparedRows);
  summary.waiverDocumentsFailed = waiverDocumentsFailed;
  summary.receiptDocumentsFailed = receiptDocumentsFailed;
  const locale = shop?.defaultLocale ?? DEFAULT_DIVER_LOCALE;
  const now = nowDate();

  return db.transaction(async (tx) => {
    const template = rows.some((row) => row.waiver)
      ? await getCurrentWaiverTemplate(tx, shopId)
      : null;

    const { identityConflicts, unavailableEmails, personIdByEmail } = await matchImportPeople(
      tx,
      shopId,
      rows,
    );

    const { seenCerts, seenSpecialty, seenNitrox } = await liveCardHolders(tx, shopId);

    for (const row of rows) {
      const emailKey = row.email;
      if (emailKey && (unavailableEmails.has(emailKey) || identityConflicts.has(emailKey))) {
        summary.rowsSkipped += 1;
        if (identityConflicts.has(emailKey))
          summary.identityConflicts = (summary.identityConflicts ?? 0) + 1;
        continue;
      }
      let personId = emailKey ? personIdByEmail.get(emailKey) : undefined;

      // A `merge` row writes evidence against the earlier row's person and leaves contacts alone; dropped when
      // that row was skipped.
      if (row.action === "merge") {
        if (!personId) {
          summary.rowsSkipped += 1;
          continue;
        }
        summary.rowsMerged += 1;
        await writeEvidence(tx, {
          row,
          personId,
          shopId,
          now,
          summary,
          seenCerts,
          seenSpecialty,
          seenNitrox,
          template,
          importedByPersonId,
          shopCurrency: shop?.currency ?? "usd",
          shopTimezone: shop?.timezone ?? "UTC",
          locale,
          declinedSizeNote,
        });
        continue;
      }

      // Normalised to E.164 with the shop's country: an export's bare national number is the ordinary case.
      const phone = phoneForStorage(row.phone, shop?.country);

      const applyUpdate = (id: string) =>
        updateImportedContact(tx, { shopId, id, row, phone, assistedContact, now });

      if (personId) {
        await applyUpdate(personId);
        summary.peopleUpdated += 1;
      } else {
        // A concurrent writer can win the email (`people_shop_email_unique`): fall back to updating the winner.
        // A savepoint, because a failed statement poisons the enclosing transaction on Postgres.
        try {
          const inserted = await tx.transaction(async (tx2) => {
            return await createPerson(tx2, {
              shopId,
              fullName: row.fullName,
              email: row.email,
              phone,
              origin: "import",
              fields: {
                dateOfBirth: row.dateOfBirth,
                emergencyContactName: row.emergencyContactName,
                emergencyContactPhone: row.emergencyContactPhone,
                diveInsurance: row.diveInsurance,
              },
            });
          });
          personId = inserted.id;
          summary.peopleCreated += 1;
        } catch (error) {
          if (!violatesUniqueIndex(error, "people_shop_email_unique")) throw error;
          const [winner] = await freshEachTurn(
            tx
              .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
              .from(peopleWithRemoved)
              .where(
                and(
                  eq(peopleWithRemoved.shopId, shopId),
                  eq(peopleWithRemoved.email, row.email ?? ""),
                  isNull(peopleWithRemoved.deletedAt),
                ),
              )
              .limit(1)
              .for("no key update"),
          );
          if (!winner) throw error;
          if (!sameImportIdentity(winner.fullName, row.fullName)) {
            if (emailKey) identityConflicts.add(emailKey);
            summary.rowsSkipped += 1;
            summary.identityConflicts = (summary.identityConflicts ?? 0) + 1;
            continue;
          }
          personId = winner.id;
          await applyUpdate(personId);
          summary.peopleUpdated += 1;
        }
        if (emailKey) personIdByEmail.set(emailKey, personId);
      }

      await writeEvidence(tx, {
        row,
        personId,
        shopId,
        now,
        summary,
        seenCerts,
        seenSpecialty,
        seenNitrox,
        template,
        importedByPersonId,
        shopCurrency: shop?.currency ?? "usd",
        shopTimezone: shop?.timezone ?? "UTC",
        locale,
        declinedSizeNote,
      });
    }

    return summary;
  });
}
