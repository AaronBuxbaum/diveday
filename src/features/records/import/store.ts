/**
 * Applies a prepared contact import to one shop (ADR 20260723-contact-importer,
 * ADR 20260724-import-waiver-acceptance). The safety normalization already
 * happened in src/lib/records/import/ — this layer only writes what that plan
 * allows, and never more:
 *   - cards insert `verified` and flagged imported (`importedAt`), awaiting a
 *     one-tap staff confirm — DiveDay trusts a card the shop's own system
 *     already checked (ADR 20260724-import-verified-cards);
 *   - specialty cards insert the same way, with the one difference that their
 *     *gate* holds until that confirm (ADR 20260725-import-specialty-cards) —
 *     the hold is in `specialtyBlocker`, not in the status written here;
 *   - people are matched by email so re-running an import updates rather than
 *     duplicates the roster;
 *   - a card number already on file is left alone, so an import never disturbs
 *     an existing (possibly already-confirmed) card;
 *   - a row claiming a prior waiver acceptance writes an immutable `completed`
 *     waiver record marked `imported`, snapshotting the shop's current
 *     template for reference only — never touched if the diver already has
 *     current signed/medical-review evidence on file;
 *   - a row recording a past booking writes one inert `prior_visits` row
 *     (ADR 20260725-import-prior-visits) and touches no operational table —
 *     no trip, no booking, no order, no roll call — so a migrated history can
 *     never reach the dock or capacity;
 *   - source payment/refund/receipt evidence writes only
 *     `imported_payment_history`: it is never a local order, Stripe charge,
 *     booking payment, or credential. A clear, shop-currency amount may join
 *     the explicitly-unverified slice of the monthly financial aggregate.
 * Everything is scoped by the shopId the caller reads from the session, never a
 * URL, and the whole batch commits in one transaction (document fetches happen
 * once, beforehand, outside it) so a preview and its commit describe the same
 * roster.
 */

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { readActiveStaffRoles } from "@/db/accounts/authz";
import { specialtyCardSpecialty } from "@/db/certifications/card-columns";
import type { AppDb } from "@/db/client";
import { contactReplaced, revokeLinksSentToOldContact } from "@/db/people/contact-change";
import { createPerson } from "@/db/people/people";
import { isUniqueConstraintViolation } from "@/db/platform/query-helpers";
import { cards, includingRemoved, people, peopleWithRemoved, shops } from "@/db/schema/index";
import { getCurrentWaiverTemplate } from "@/db/waivers/waivers";
import { ingestImageUrl } from "@/features/platform/storage";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { canImportShopData } from "@/lib/accounts/authz";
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
  /** Rows that added cards/waiver to a diver an earlier row in the same file brought in. */
  rowsMerged: number;
  cardsAdded: number;
  cardsSkippedExisting: number;
  /** Specialty cards written, flagged imported (ADR 20260725-import-specialty-cards). */
  specialtyAdded: number;
  specialtySkippedExisting: number;
  /**
   * A card number on the file is already live in this shop on a **different**
   * diver, so the unique index forbids a second row and nothing was written for
   * this one. Reported apart from "already on file" because that phrasing would
   * tell an owner this diver is carded when they are not.
   */
  cardsHeldByAnotherDiver: number;
  nitroxAdded: number;
  nitroxSkippedExisting: number;
  /** Imported as a trusted, completed `imported` waiver record (ADR 20260724-import-waiver-acceptance). */
  waiversAdded: number;
  /** The diver already had a current signed/medical-review record on file, untouched. */
  waiversSkippedExisting: number;
  /**
   * The diver is on a medical hold (a live referral or a retired physician refusal), so no waiver
   * was imported. Never folded into `waiversSkippedExisting`: the dock holds this diver as
   * Blocked until a physician clears them, which "a current waiver" would contradict.
   */
  waiversSkippedMedicalHold: number;
  /** The shop has no waiver template configured, so there was nothing to snapshot against. */
  waiversSkippedNoTemplate: number;
  /** A waiver_document_url / medical_document_url did not fetch/store and was left off the record. */
  waiverDocumentsFailed: number;
  /** A receipt_document_url did not fetch/store and was left off the source history row. */
  receiptDocumentsFailed: number;
  /** Prior-shop visits written as inert history (ADR 20260725-import-prior-visits). */
  visitsAdded: number;
  /** The same visit was already imported — a re-run of the same bookings export. */
  visitsSkippedExisting: number;
  /** Unverified imported payment/refund/receipt rows added to Orders history. */
  paymentHistoryAdded: number;
  /** The same source financial row was already imported and was left untouched. */
  paymentHistorySkippedExisting: number;
  /** Internal / staff / diver notes imported onto diver profiles. */
  notesAdded: number;
  /**
   * Sizes the file carried that no size box could hold, filed as staff notes
   * instead. Counted on the result screen because the per-row
   * warnings live in the preview, and a shop importing four hundred rows will
   * not catch twelve of them there.
   */
  sizesDeclined: number;
  rowsSkipped: number;
  identityConflicts?: number;
};

/**
 * A batch import can carry up to MAX_IMPORT_ROWS (20,000) rows, each with up to
 * three document URLs — an unbounded `Promise.all` over every fetch at once
 * would open thousands of simultaneous outbound connections from one staff
 * submission. Capped low and fixed regardless of row count: this is
 * resource-exhaustion protection for the server, not a per-shop rate limit.
 */
const DOCUMENT_FETCH_CONCURRENCY = 6;

/** Runs `worker` over `items` with at most `concurrency` calls in flight at once. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => run()));
  return results;
}

/**
 * Fetches each row's raw waiver/medical/receipt document URL once, server-side,
 * and re-stores it in DiveDay's own storage — the same SSRF-safe pipeline a
 * staff-pasted dive-site image goes through
 * (`src/features/platform/storage/ingest-url.ts`) — before anything is written. Network I/O
 * on purpose stays outside `commitContactImport`'s transaction; a failed or
 * unconfigured fetch drops that one document (counted, never fatal to the
 * row). Fetches run at a bounded concurrency (`DOCUMENT_FETCH_CONCURRENCY`),
 * never one `Promise.all` per document across the whole batch.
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

/** The stored value when there is one, otherwise `value`: an assisted cell only fills a blank. */
function fillBlank(column: AnyPgColumn, value: string) {
  return sql<string>`coalesce(nullif(btrim(${column}), ''), ${value})`;
}

/**
 * The words for a size the import could not store, written by the caller (the page
 * is where words are chosen; `src/db` returns codes and takes the wording in).
 */
export type DeclinedSizeNote = (
  locale: string | null | undefined,
  kind: RentalItemKind,
  value: string,
) => string;

/**
 * Write the importable rows of a prepared plan. Returns a per-family tally the
 * UI reports verbatim — the honest record of what a click actually did.
 */
export async function commitContactImport(
  db: AppDb,
  shopId: string,
  prepared: PreparedImport,
  importedByPersonId: string,
  declinedSizeNote: DeclinedSizeNote,
): Promise<ImportSummary> {
  // `merge` rows are written too — they are the second and third cards of a
  // diver an earlier row brought in (ADR 20260725-import-specialty-cards).
  const preparedRows = prepared.rows.filter((row) => row.action !== "skip");
  // A column a Claude assist matched is not the shop's own header: it may
  // fill an emergency contact the record lacks, never replace one on file
  // (ADR 20261018-claude-assists).
  const assistedContact = new Set(
    prepared.mapping.filter((entry) => entry.assisted).map((entry) => entry.field),
  );
  const summary: ImportSummary = {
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
  if (preparedRows.length === 0) return summary;

  const [shop] = await db
    .select({
      currency: shops.currency,
      country: shops.addressCountry,
      // The shop's own language. `commitContactImport` takes no locale — it is
      // not a request — and the one line it words through the caller's function (a declined size)
      // lands in a note a staffer reads later, so the shop's
      // default is the only honest answer. Same reading `push-subscriptions.ts`
      // takes for a message with no reader in front of it.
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

    // Match existing divers by email so a re-import updates the roster instead
    // of minting a second person row (and orphaning the first's cards, waivers,
    // and fit). Emails were lower-cased and de-duplicated in prepare.
    const emails = [
      ...new Set(rows.map((row) => row.email).filter((v): v is string => Boolean(v))),
    ];
    const existingPeople = emails.length
      ? await tx
          .select({ id: people.id, email: people.email })
          .from(people)
          .where(and(eq(people.shopId, shopId), inArray(people.email, emails)))
      : [];
    // A merge row may add a card without updating the person. Hold the same
    // person locks as one-tap planning, in stable order, for the whole import.
    // People created below are already owned by this transaction.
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
    const lockedEmails = new Map(
      lockedPeople.map((person) => [person.id, person.email?.toLowerCase()]),
    );
    // An erasure or removal can commit while the lock waits. Do not use the
    // earlier lookup to write back into that record or recreate it in this
    // import; skip every row for that now-unavailable match.
    const unavailableEmails = new Set(
      existingPeople.flatMap((person) =>
        person.email && lockedEmails.get(person.id) !== person.email.toLowerCase()
          ? [person.email.toLowerCase()]
          : [],
      ),
    );
    const personIdByEmail = new Map(
      existingPeople.flatMap((p) => (p.email ? [[p.email.toLowerCase(), p.id] as const] : [])),
    );

    // A card already on file is never touched: the import must not overwrite
    // evidence a staffer may have already verified. Each map is keyed exactly
    // like that family's unique index, and carries the `personId` that holds the
    // card — because "already on this diver" (a true no-op) and "that number is
    // live on a *different* diver in this shop" are different facts, and
    // reporting the second as the first tells an owner a diver is carded when
    // they are not (`security-reviewer` finding).
    const liveCerts = await tx
      .select({
        agency: cards.agency,
        identifier: cards.identifier,
        personId: cards.personId,
      })
      .from(cards)
      .where(and(eq(cards.shopId, shopId), eq(cards.kind, "level"), isNull(cards.deletedAt)));
    // A self-declared row has no card number at all, so it can neither collide
    // with an incoming one nor prove a diver is already carded — it drops out
    // of the dedupe map rather than keying it on an empty string, which would
    // make every numberless row look like the same card.
    const seenCerts = new Map(
      liveCerts
        .filter((c) => c.identifier !== null)
        .map((c) => [cardKey(c.agency, c.identifier as string), c.personId]),
    );

    // Keyed on the specialty too, matching
    // cards_specialty_shop_agency_specialty_identifier_unique: an agency
    // number identifies the diver, so one number legitimately carries a diver's
    // Deep *and* Wreck cards (ADR 20260725-import-specialty-cards).
    const liveSpecialty = await tx
      .select({
        agency: cards.agency,
        specialty: specialtyCardSpecialty,
        identifier: cards.identifier,
        personId: cards.personId,
      })
      .from(cards)
      .where(and(eq(cards.shopId, shopId), eq(cards.kind, "specialty"), isNull(cards.deletedAt)));
    // Numberless rows drop out, the same way the nitrox map below drops its
    // own: a row with no identifier is a card nobody has read a number off —
    // a shop-issued one awaiting its agency number — and it
    // cannot be what an incoming numbered card is a duplicate of.
    const seenSpecialty = new Map(
      liveSpecialty
        .filter((c) => c.identifier !== null)
        .map((c) => [specialtyKey(c.agency, c.specialty, c.identifier as string), c.personId]),
    );

    const liveNitrox = await tx
      .select({
        agency: cards.agency,
        identifier: cards.identifier,
        personId: cards.personId,
      })
      .from(cards)
      .where(and(eq(cards.shopId, shopId), eq(cards.kind, "nitrox"), isNull(cards.deletedAt)));
    // Numberless self-declared rows drop out here for the same reason.
    const seenNitrox = new Map(
      liveNitrox
        .filter((c) => c.identifier !== null)
        .map((c) => [cardKey(c.agency, c.identifier as string), c.personId]),
    );

    for (const row of rows) {
      const emailKey = row.email?.toLowerCase();
      if (emailKey && (unavailableEmails.has(emailKey) || identityConflicts.has(emailKey))) {
        summary.rowsSkipped += 1;
        if (identityConflicts.has(emailKey))
          summary.identityConflicts = (summary.identityConflicts ?? 0) + 1;
        continue;
      }
      let personId = emailKey ? personIdByEmail.get(emailKey) : undefined;

      // A `merge` row is the same diver as an earlier row in this file (a
      // certification export lists one row per card). Its evidence is written
      // below against the person that row created; its contact fields are left
      // alone, and it is not counted as a person created or updated. If the
      // earlier row was itself skipped there is no person to attach to, so the
      // row is dropped rather than minting a second diver.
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
          locale,
          declinedSizeNote,
        });
        continue;
      }

      // Normalised before either branch writes it. A CSV is the one door where
      // the numbers are somebody else's export — a bare national column out of
      // the incumbent system is the ordinary case, not the odd one — and a bare
      // number in `people.phone` means whatever the shop's address says today
      // (`storedPhone`, src/db/people/person-phone.ts). The shop's country is read
      // once for the whole file, above, rather than per row.
      const phone = phoneForStorage(row.phone, shop?.country);

      // Matching identity may refresh presentation; contact fields only
      // fill in where the import actually carries a value.
      const applyUpdate = async (id: string) => {
        const [before] = phone
          ? await tx
              .select({ phone: peopleWithRemoved.phone })
              .from(includingRemoved(peopleWithRemoved))
              .where(and(eq(peopleWithRemoved.id, id), eq(peopleWithRemoved.shopId, shopId)))
              .limit(1)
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
        // A file that replaces a diver's phone takes the links texted to the
        // old number with it, as a staff edit does; filling a missing
        // one takes nothing.
        if (
          before &&
          contactReplaced({ email: null, phone: before.phone }, { email: null, phone })
        ) {
          await revokeLinksSentToOldContact(tx, { shopId, personId: id, now });
        }
      };

      if (personId) {
        await applyUpdate(personId);
        summary.peopleUpdated += 1;
      } else {
        // A concurrent booking/wait-list/other import row can win the same
        // email between the batch lookup above and this insert
        // (people_shop_email_unique, CR-008) — fall back to updating the
        // winner's row instead of throwing, same as the branch above. The
        // insert runs in a nested transaction (savepoint): on real Postgres
        // a failed statement aborts the whole enclosing `tx` until an
        // explicit rollback, and a plain try/catch here would poison `tx`
        // for the reread below instead of converging on the winner
        // (see src/db/people/people.ts's findOrCreatePerson for the same pattern).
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
          if (!isUniqueConstraintViolation(error)) throw error;
          const [winner] = await tx
            .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
            .from(peopleWithRemoved)
            .where(
              and(
                eq(peopleWithRemoved.shopId, shopId),
                sql`lower(${peopleWithRemoved.email}) = lower(${row.email ?? ""})`,
                isNull(peopleWithRemoved.deletedAt),
              ),
            )
            .limit(1)
            .for("no key update");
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
        locale,
        declinedSizeNote,
      });
    }

    return summary;
  });
}

/**
 * Re-checks import privilege against the database, not the session's JWT —
 * roles are copied into the stateless token at sign-in and can be up to its
 * lifetime stale, so a demoted or disabled manager must lose the ability to
 * write the roster immediately, not at token expiry. Mirrors the export gate
 * (canPersonExportShopData). Requires a live person in this shop, an active
 * login, and a current owner/manager role.
 */
export async function canPersonImportShopData(
  db: AppDb,
  shopId: string,
  personId: string,
): Promise<boolean> {
  const roles = await readActiveStaffRoles(db, shopId, personId);
  return roles !== null && canImportShopData(roles);
}
