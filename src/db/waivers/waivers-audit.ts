/**
 * Waivers: reading signed records back — the integrity audit, one signed
 * record for staff, a diver's own copy, and every signed release a person
 * holds. Imported through the `./waivers` barrel.
 */

import { and, asc, count, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import { personSearchMatch } from "@/db/people/person-search";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema";
import { guardianSignatureOf } from "@/lib/people/guardian";
import { firstRow } from "@/lib/platform/must-exist";
import { isUuid } from "@/lib/platform/uuid";
import { flaggedMedicalPrompts } from "@/lib/waivers/medical";
import { verifyWaiverIntegrity, type WaiverSealedFields } from "@/lib/waivers/waiver-integrity";
import {
  WAIVER_SEALED_COLUMNS,
  WAIVER_STATE_COLUMNS,
  type WaiverStateRecord,
} from "./waiver-record-columns";

const recorder = alias(includingRemoved(peopleWithRemoved), "waiver_recorder");
const recorderScope = and(
  eq(recorder.id, waiverRecords.recordedByPersonId),
  eq(recorder.shopId, waiverRecords.shopId),
  isNull(recorder.anonymizedAt),
);

/** How many audit rows the Signatures tab shows per page. */
export const WAIVER_INTEGRITY_PAGE_SIZE = PAGE_SIZE.list;

/** The join shape both `listWaiverIntegrityAudit` and `getSignedWaiverRecordForShop` select. */
type WaiverAuditJoinRow = {
  /** Sealed columns only: never the bearer token or an unsigned draft. */
  record: WaiverSealedFields;
  personName: string;
  signatureMethod: string | null;
  recorderName: string | null;
  recordedAt: Date | null;
  tripId: string | null;
  tripTitle: string | null;
  tripStartsAt: Date | null;
};

/**
 * Shared row shaping for the signature log: never the bearer token, never
 * the raw medical questionnaire. A medical hold is the `status` and where it
 * stands is the two clearance stamps; `flaggedPrompts` is only the "answered
 * yes" prompts a reviewer must check, the same summary `flaggedMedicalPrompts`
 * gives the trip roster (`RosterSection.tsx`), and is empty on a paper or
 * status-only hold that stores no answers.
 */
function toSignedWaiverEntry(row: WaiverAuditJoinRow) {
  return {
    id: row.record.id,
    personId: row.record.personId,
    personName: row.personName,
    signatureMethod: row.signatureMethod,
    recorderName: row.recorderName,
    recordedAt: row.recordedAt,
    templateTitle: row.record.templateTitle,
    tripId: row.tripId,
    tripTitle: row.tripTitle,
    tripStartsAt: row.tripStartsAt,
    status: row.record.status,
    signedAt: row.record.signedAt,
    /**
     * Which release this signature was given against — the fact that decides
     * whether it still counts (`isCompletedWaiverCurrent`), and the one thing
     * a reviewer reading the log back cannot infer from anything else on the
     * row. Already on `row.record`, so it costs no column and no join.
     */
    templateVersion: row.record.templateVersion,
    /** Who co-signed a minor's release, or null (ADR 20260907-guardian-co-signature). */
    guardian: guardianSignatureOf(row.record),
    integrity: verifyWaiverIntegrity(row.record),
    /**
     * Where a medical hold stands. A clearance leaves the record
     * `medical_review` (`isCleanCompletion`), so without these the log could
     * not tell a cleared diver from one nobody has heard back about.
     */
    medicalClearedAt: row.record.medicalClearedAt,
    medicalClearanceDeclinedAt: row.record.medicalClearanceDeclinedAt,
    flaggedPrompts:
      row.record.status === "medical_review" && row.record.medicalAnswers
        ? flaggedMedicalPrompts(row.record.medicalAnswers)
        : [],
  };
}

export type SignedWaiverEntry = ReturnType<typeof toSignedWaiverEntry>;

/**
 * The signed-record views the Waivers page offers beside "All": records whose
 * seal cannot be checked (`verifyWaiverIntegrity` → `unsealed`: no hash or no
 * seal version, which is every imported record and anything signed before
 * sealing) or whose seal failed its last check (`integrity_valid` false: an edit after signing, the
 * record a reviewer goes looking for),
 * and every record that went to a physician (`medical_review`): a
 * referral nobody has answered, one the physician did not clear, and one they
 * cleared, which keeps its status and stays in the diver's medical history.
 * Each row carries which of the three it is, and the log says so. The hold
 * is the status, not the answers: a paper or status-only hold stores none and
 * still refuses boarding (`src/lib/boarding/readiness/`), so the view must not need
 * them.
 */
export const SIGNED_RECORD_VIEWS = ["unchecked", "medical"] as const;
export type SignedRecordView = (typeof SIGNED_RECORD_VIEWS)[number];

export function signedRecordViewParam(value: string | undefined): SignedRecordView | undefined {
  return SIGNED_RECORD_VIEWS.find((view) => view === value);
}

function signedRecordViewWhere(view: SignedRecordView | undefined) {
  if (view === "unchecked")
    return or(
      isNull(waiverRecords.integrityHash),
      isNull(waiverRecords.integrityVersion),
      eq(waiverRecords.integrityValid, false),
    );
  if (view === "medical") return eq(waiverRecords.status, "medical_review");
  return undefined;
}

export type WaiverIntegrityAuditPage = {
  entries: SignedWaiverEntry[];
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
};

/**
 * Signed evidence audit — the signature log's data (`/shop/[shopSlug]/waivers`)
 * and its integrity check. Every row is shop-scoped by `shopId` (never trust a
 * route param for this — see the query's `where`), joins the trip the record
 * was issued against (null only for an imported record, which carries no
 * booking), and intentionally excludes bearer tokens and the raw medical
 * questionnaire (see `toSignedWaiverEntry`). One page at a time (ordered by
 * signature, then id for a stable tiebreak) so a shop with years of signed
 * waivers costs one page, not the whole table.
 *
 * Offset-paged, like the roster and the orders index. It was a forward-only
 * keyset cursor, which meant a staffer auditing deep history had "Show more"
 * and "Back to top" and nothing in between — no way back one page, and no way
 * to see how much evidence was left (ADR 20260803-one-pagination-model). This
 * is an audit trail, so "page 4 of 31" is not a nicety: it is how a reviewer
 * knows what they have and have not walked.
 *
 * The count carries the same `innerJoin people` the page does, so the two can
 * never disagree about how many rows exist. A search (the diver's name, email
 * or phone, through `personSearchMatch`) and a {@link SignedRecordView} narrow
 * both together.
 */
export async function listWaiverIntegrityAudit(
  db: DbExecutor,
  shopId: string,
  options: { page?: number; limit?: number; query?: string; view?: SignedRecordView } = {},
): Promise<WaiverIntegrityAuditPage> {
  const { query = "" } = options;
  const scope = and(
    eq(waiverRecords.shopId, shopId),
    inArray(waiverRecords.status, ["completed", "medical_review"]),
    personSearchMatch(peopleWithRemoved, { shopId, query }),
    signedRecordViewWhere(options.view),
  );

  const paged = await offsetPage({
    page: options.page,
    pageSize: options.limit ?? WAIVER_INTEGRITY_PAGE_SIZE,
    countRows: async () => {
      const rows = await db
        .select({ total: count() })
        .from(waiverRecords)
        .innerJoin(
          includingRemoved(peopleWithRemoved),
          and(
            eq(peopleWithRemoved.id, waiverRecords.personId),
            eq(peopleWithRemoved.shopId, waiverRecords.shopId),
          ),
        )
        .where(scope);
      return firstRow(rows, "a count").total;
    },
    fetchRows: async (offset, limit) =>
      db
        .select({
          record: WAIVER_SEALED_COLUMNS,
          personName: peopleWithRemoved.fullName,
          signatureMethod: waiverRecords.signatureMethod,
          recorderName: recorder.fullName,
          recordedAt: waiverRecords.completedAt,
          tripId: tripsWithDeleted.id,
          tripTitle: tripsWithDeleted.title,
          tripStartsAt: tripsWithDeleted.startsAt,
        })
        .from(waiverRecords)
        .innerJoin(
          includingRemoved(peopleWithRemoved),
          and(
            eq(peopleWithRemoved.id, waiverRecords.personId),
            eq(peopleWithRemoved.shopId, waiverRecords.shopId),
          ),
        )
        .leftJoin(recorder, recorderScope)
        .leftJoin(
          bookings,
          and(eq(bookings.id, waiverRecords.bookingId), eq(bookings.shopId, waiverRecords.shopId)),
        )
        .leftJoin(
          includingDeleted(tripsWithDeleted),
          and(
            eq(tripsWithDeleted.id, bookings.tripId),
            eq(tripsWithDeleted.shopId, waiverRecords.shopId),
          ),
        )
        .where(scope)
        .orderBy(
          // In the "Unsealed or changed" view a failed seal leads: it is the
          // one to stop for, and imported records, unsealed by design, would bury it.
          ...(options.view === "unchecked"
            ? [sql`coalesce(${waiverRecords.integrityValid} = false, false) desc`]
            : []),
          desc(waiverRecords.signedAt),
          asc(peopleWithRemoved.fullName),
          desc(waiverRecords.id),
        )
        .limit(limit)
        .offset(offset),
  });

  return {
    entries: paged.rows.map(toSignedWaiverEntry),
    page: paged.page,
    pageCount: paged.pageCount,
    pageSize: paged.pageSize,
    total: paged.total,
  };
}

/**
 * One signed record, by id, for the Signatures tab's "jump to a record"
 * entry point — the trip roster's "View signed record" link
 * (`RosterSection.tsx`), which a shop with a lot of signed history can
 * easily point past `listWaiverIntegrityAudit`'s current page. Shop-scoped
 * exactly like the audit: `shopId` gates the row, never a route param, so a
 * copied or guessed record id from another shop resolves to nothing rather
 * than that shop's medical-adjacent record.
 */
export async function getSignedWaiverRecordForShop(
  db: DbExecutor,
  shopId: string,
  recordId: string,
) {
  const [row] = await db
    .select({
      record: WAIVER_SEALED_COLUMNS,
      personName: peopleWithRemoved.fullName,
      signatureMethod: waiverRecords.signatureMethod,
      recorderName: recorder.fullName,
      recordedAt: waiverRecords.completedAt,
      tripId: tripsWithDeleted.id,
      tripTitle: tripsWithDeleted.title,
      tripStartsAt: tripsWithDeleted.startsAt,
    })
    .from(waiverRecords)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, waiverRecords.personId),
        eq(peopleWithRemoved.shopId, waiverRecords.shopId),
      ),
    )
    .leftJoin(recorder, recorderScope)
    .leftJoin(
      bookings,
      and(eq(bookings.id, waiverRecords.bookingId), eq(bookings.shopId, waiverRecords.shopId)),
    )
    .leftJoin(
      includingDeleted(tripsWithDeleted),
      and(
        eq(tripsWithDeleted.id, bookings.tripId),
        eq(tripsWithDeleted.shopId, waiverRecords.shopId),
      ),
    )
    .where(
      and(
        eq(waiverRecords.id, recordId),
        eq(waiverRecords.shopId, shopId),
        inArray(waiverRecords.status, ["completed", "medical_review"]),
      ),
    )
    .limit(1);
  return row ? toSignedWaiverEntry(row) : null;
}

/**
 * **One signed release, whole** — what "View signed record" opens.
 *
 * The signature log's row says a release exists; this is the release: what
 * the diver signed, how, when, the questionnaire they answered, and what a
 * physician said about it. Scoped by shop *and* by the diver whose record the
 * URL names, so a record id from one diver's page never opens another's.
 * Superseded records are included on purpose — a refusal retired off its seat
 * is still evidence — and pending ones are not: an unsigned link has nothing
 * to show and its token must never reach a staff page.
 */
export async function getSignedWaiverForDiver(
  db: DbExecutor,
  input: {
    shopId: string;
    personId: string;
    recordId: string;
    /** `can(…, "readMedicalAnswers")`: every answer and the physician's name, or only the prompts that flagged. */
    readsMedicalAnswers: boolean;
    /**
     * Leave every answer out even for a reader allowed them: the signed
     * record page's render, which shows them only after a recorded tap.
     */
    withholdAnswers?: boolean;
    /**
     * `canReadMedicalAlert` with no departure in hand (owner or manager): the
     * medical alert's words, unless `withholdAnswers` keeps them for the tap.
     */
    readsMedicalAlert?: boolean;
  },
) {
  if (!isUuid(input.recordId) || !isUuid(input.personId)) return null;
  const [row] = await db
    .select({
      record: waiverRecords,
      personName: peopleWithRemoved.fullName,
      recorderName: recorder.fullName,
      tripId: tripsWithDeleted.id,
      tripTitle: tripsWithDeleted.title,
      tripStartsAt: tripsWithDeleted.startsAt,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
    })
    .from(waiverRecords)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, waiverRecords.personId),
        eq(peopleWithRemoved.shopId, waiverRecords.shopId),
      ),
    )
    .leftJoin(recorder, recorderScope)
    .leftJoin(
      bookings,
      and(eq(bookings.id, waiverRecords.bookingId), eq(bookings.shopId, waiverRecords.shopId)),
    )
    .leftJoin(
      includingDeleted(tripsWithDeleted),
      and(
        eq(tripsWithDeleted.id, bookings.tripId),
        eq(tripsWithDeleted.shopId, waiverRecords.shopId),
      ),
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
  const { record } = row;
  // A release on a seat still held over who is in it (H-20260724-one-person-per-email) may not be this
  // diver's: what it says about them waits for that confirmation, as it does
  // on the roster.
  const identityHeld = Boolean(row.identityUnconfirmedAt);
  const answers = identityHeld ? null : record.medicalAnswers;
  const medicalAlert = identityHeld ? null : record.medicalAlert;
  return {
    id: record.id,
    personId: record.personId,
    personName: row.personName,
    identityHeld,
    trip:
      row.tripId && row.tripTitle
        ? { id: row.tripId, title: row.tripTitle, startsAt: row.tripStartsAt }
        : null,
    status: record.status,
    signedAt: record.signedAt,
    signedName: identityHeld ? null : record.signedName,
    signatureMethod: record.signatureMethod,
    /** Which kind of door signed it; null on an import. */
    signedVia: record.signedVia,
    recorderName: row.recorderName,
    recordedAt: record.completedAt,
    templateTitle: record.templateTitle,
    templateVersion: record.templateVersion,
    templateBody: record.templateBody,
    guardian: identityHeld ? null : guardianSignatureOf(record),
    integrity: verifyWaiverIntegrity(record),
    /**
     * When the co-signing guardian's address was erased on request (H-20261007-guardian-email-erasure) —
     * the note a redacted release carries, so its blank address reads as the
     * shop's act rather than as a field nobody filled.
     */
    guardianEmailErasedAt: record.guardianEmailErasedAt,
    /** Which seal is on it — the redaction note is only true under version 4. */
    integrityVersion: record.integrityVersion,
    /**
     * Whether a questionnaire is stored and readable here at all: what the
     * signed record page offers "Show answers" on, without
     * putting a single answer in its render.
     */
    medicalAnswersOnFile: answers !== null,
    /** Every answer, for an owner or manager; null for anyone else. */
    medicalAnswers: input.readsMedicalAnswers && !input.withholdAnswers ? answers : null,
    /** What the roster shows every staff role: the prompts that flagged, on a record held for them. */
    flaggedPrompts:
      answers && record.status === "medical_review" ? flaggedMedicalPrompts(answers) : [],
    medicalClearedAt: record.medicalClearedAt,
    medicalClearanceDeclinedAt: record.medicalClearanceDeclinedAt,
    medicalClearanceEvaluatedOn: record.medicalClearanceEvaluatedOn,
    medicalClearancePhysicianName: input.readsMedicalAnswers
      ? record.medicalClearancePhysicianName
      : null,
    medicalClearanceDocumentOnFile: Boolean(record.medicalClearanceDocumentUrl),
    /** The file on file is the form the diver sent, accepted by staff. */
    medicalClearanceDocumentFromDiver: record.medicalClearanceDocumentFromDiver,
    supersededAt: record.supersededAt,
    /**
     * The medical alert for the crew: whether one is on file,
     * which every staff role that opens the record sees, and its words for an
     * owner or manager only after a recorded tap. A held seat says neither.
     */
    medicalAlertOnFile: medicalAlert !== null,
    medicalAlert: input.readsMedicalAlert && !input.withholdAnswers ? medicalAlert : null,
    /** When the diver's personal data was erased from this record, which nulls the alert. */
    erasedAt: record.anonymizedAt,
  };
}

export type SignedWaiverForDiver = NonNullable<Awaited<ReturnType<typeof getSignedWaiverForDiver>>>;

/**
 * Every *signed* release on file for a set of divers at a shop, grouped by
 * person — the evidence the sign-once rule draws on. Includes both `completed`
 * and `medical_review` records (a superseded one only when it was given on
 * the signer's own seat — see the query): the caller needs the
 * medical holds too, so a stale clean signature can never carry a diver past a
 * newer, unresolved medical review. Currency (template version, age) is decided
 * per booking by `effectiveWaiverForBooking`.
 */
export async function listSignedWaiversByPerson(
  db: DbExecutor,
  shopId: string,
  personIds: string[],
  options: { anySeat?: boolean } = {},
): Promise<Map<string, WaiverStateRecord[]>> {
  const byPerson = new Map<string, WaiverStateRecord[]>();
  if (personIds.length === 0) return byPerson;
  const rows = await db
    .select({ record: WAIVER_STATE_COLUMNS })
    .from(waiverRecords)
    .leftJoin(
      bookings,
      and(eq(bookings.id, waiverRecords.bookingId), eq(bookings.shopId, waiverRecords.shopId)),
    )
    .where(
      and(
        eq(waiverRecords.shopId, shopId),
        inArray(waiverRecords.personId, personIds),
        inArray(waiverRecords.status, ["completed", "medical_review"]),
        // A superseded record stays in the evidence when it was given on the
        // signer's own seat (or no seat). A referral no physician cleared — a
        // retired refusal, or a rider's lapsed hold its seat sent a fresh link
        // past — because superseding moves a hold off a seat and answers
        // nothing, so it still outranks every signature older than it
        // (`isUnclearedReferral`), or sign-once would fall back past it. A
        // clean signature, so the diver record reads "lapsed" rather than
        // "nothing on file" while the link is out; every currency check
        // refuses a superseded record, so it never stands.
        //
        // Never one given on a seat that now belongs to somebody else, hold
        // or not: a split or claimed seat's records are superseded under the
        // matched diver's name but were someone else's answers
        // (`splitBookingIdentity`, the seat claim).
        // `anySeat` (the merge's set-aside) drops that last rule: a seat
        // the merge left behind on the merged-away record still carries the
        // retired refusal given on it.
        options.anySeat
          ? undefined
          : or(
              isNull(waiverRecords.supersededAt),
              or(isNull(waiverRecords.bookingId), eq(bookings.personId, waiverRecords.personId)),
            ),
        // **A clean release signed on a held seat does not carry**.
        // Until staff confirm who took the seat, whoever held its link may
        // not be this diver, and their "no" to every medical question must
        // not clear the diver's other bookings or outrank a real hold. The
        // seat's own release still reaches it as `bookingWaiver`. A medical
        // hold signed there still carries: failing toward the hold is safe.
        or(
          isNull(waiverRecords.bookingId),
          isNull(bookings.identityUnconfirmedAt),
          eq(waiverRecords.status, "medical_review"),
        ),
      ),
    )
    .then((joined) => joined.map((row) => row.record));
  for (const row of rows) {
    const list = byPerson.get(row.personId) ?? [];
    list.push(row);
    byPerson.set(row.personId, list);
  }
  return byPerson;
}
