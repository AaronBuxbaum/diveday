// file-length-ok: over the limit when the rule was set
/** Waivers, the bearer's side: token, draft, guardian co-signature, emergency contact, completion. Import via `./waivers`. */

import { and, desc, eq, getTableColumns, gt, isNotNull, isNull, sql } from "drizzle-orm";
import {
  capabilityClaim,
  claimCapability,
  spendCapability,
  type VerifiedCapability,
  verifyCapability,
} from "@/db/accounts/capabilities";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { publishManifestEventsForPerson } from "@/db/boarding/manifest-events";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordDiverActivity } from "@/db/platform/operations";
import { unshownOrder } from "@/db/platform/query-helpers";
import type { DraftGuardian, MedicalAnswers, WaiverDraft, WaiverSignedVia } from "@/db/schema";
import {
  activityEvents,
  bookings,
  capabilities,
  includingRemoved,
  peopleWithRemoved,
  waiverRecords,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import {
  markWaiverStarted,
  recordKeyOf,
  sealWaiverRecord,
  signPendingWaiver,
} from "@/db/waivers/waiver-records";
import { hashBearerToken } from "@/lib/accounts/bearer-tokens";
import { readEmergencyContact } from "@/lib/messages/contact";
import { toEmailOrNull } from "@/lib/people/email";
import {
  type GuardianRelationship,
  guardianSignatureRequired,
  isGuardianRelationship,
  signingDate,
} from "@/lib/people/guardian";
import { personNamesMatch } from "@/lib/people/person-name";
import { readDraftMedicalAlert, readMedicalAlert } from "@/lib/safety/medical-alert";
import { nowDate } from "@/lib/time/clock";
import { calculateMedicalResult, validateMedicalAnswers } from "@/lib/waivers/medical";
import { localTypedConsentProvider } from "@/lib/waivers/signatures";
import {
  computeWaiverIntegrityHash,
  WAIVER_INTEGRITY_VERSION_SIGNED,
} from "@/lib/waivers/waiver-integrity";
import { buildShopAnswers, draftShopAnswersFrom } from "@/lib/waivers/waiver-questions";
import { isUnresolvedMedicalHold, needsMedicalReview } from "@/lib/waivers/waivers";
import {
  clearWaiverDrafts,
  type DraftDoor,
  readWaiverDraft,
  recordDoorDraft,
} from "./waiver-drafts";
import { personContactLeadTyped, seatMinorDeclared } from "./waiver-signing";
import { doctorPageOpen } from "./waivers-medical";
import {
  getCurrentWaiverTemplate,
  getWaiverTemplateQuestions,
  shopTimezone,
} from "./waivers-templates";

export type TokenWaiverState =
  | { state: "unavailable" }
  | {
      state: "available";
      record: typeof waiverRecords.$inferSelect;
      /** What this door saved, and only this door; null when it saved nothing. */
      draft: WaiverDraft | null;
    }
  | { state: "completed"; record: typeof waiverRecords.$inferSelect };

/** Which record a signing request is about, as a key this module made; never a raw token from the browser. */
export type WaiverKey = ThreadWaiverKey | LinkWaiverKey;

/** Every capability a `LinkWaiverKey` comes from. */
type LinkPurpose = "waiver_link" | "release_link";

/**
 * A release opened through a link (`waiverLinkDoor`), re-checked on every read and spent with the signature.
 * `counter`: a `waiver_link` QR or Copy link, half an hour, first phone. `release`: a mailed `release_link`, a week.
 * It carries no readiness authority.
 */
export type LinkWaiverKey = {
  readonly kind: "counter" | "release";
  /** Which door opened it; the signature spends the link of this purpose and no other. */
  readonly purpose: LinkPurpose;
  readonly shopId: string;
  /** The seat the release is for; null for a release with no seat. */
  readonly bookingId: string | null;
  readonly recordId: string;
  /** The link itself, spent by the signature. */
  readonly token: string;
  /** The link's row id: the drafts saved through a counter link are that phone's own. */
  readonly linkId: string;
  /** When the link stops opening anything, for the form's "works until" line. */
  readonly expiresAt: Date;
};

/** A counter tablet's or a Copy link's key (`waiver_link`). */
export type CounterWaiverKey = LinkWaiverKey & { readonly kind: "counter" };

/**
 * The release signed in the diver's own thread, pinned by id. Only `threadWaiverKey` makes one, and only for a
 * caller that verified the readiness capability (or the party lead's, `partySeatWaiverKey`): the key is the authority.
 */
export type ThreadWaiverKey = {
  readonly kind: "thread";
  /** Diver's own link or a party lead's (`signed_via`); it widens nothing. */
  readonly via: "thread" | "party_door";
  readonly shopId: string;
  readonly bookingId: string;
  readonly recordId: string;
};

/** Keys `threadWaiverKey` issued, by identity: an object shaped like a key from the browser is not one. */
const issuedThreadKeys = new WeakSet<ThreadWaiverKey>();

/** Every link key `waiverLinkDoor` handed out, by identity, for the same reason. */
const issuedLinkKeys = new WeakSet<LinkWaiverKey>();

/**
 * The seat's own current release for a verified readiness capability: newest unsuperseded, issued for this
 * booking and naming the seat's current holder. A cancelled seat has none.
 */
export async function threadWaiverKey(
  db: DbExecutor,
  input: { shopId: string; bookingId: string },
  via: ThreadWaiverKey["via"] = "thread",
): Promise<ThreadWaiverKey | null> {
  const [row] = await db
    .select({
      id: waiverRecords.id,
      status: waiverRecords.status,
      templateId: waiverRecords.templateId,
      templateVersion: waiverRecords.templateVersion,
      templateGeneration: waiverRecords.templateGeneration,
    })
    .from(waiverRecords)
    .innerJoin(
      bookings,
      and(
        eq(bookings.id, waiverRecords.bookingId),
        eq(bookings.shopId, waiverRecords.shopId),
        eq(bookings.personId, waiverRecords.personId),
      ),
    )
    .where(
      and(
        eq(waiverRecords.shopId, input.shopId),
        eq(waiverRecords.bookingId, input.bookingId),
        isNull(waiverRecords.supersededAt),
        seatNotCancelled,
        // A held seat's link may be in someone else's hands: the thread opens
        // nothing on it, not even a signed release's medical status.
        isNull(bookings.identityUnconfirmedAt),
      ),
    )
    .orderBy(...unshownOrder(desc(waiverRecords.createdAt), desc(waiverRecords.id)))
    .limit(1);
  if (!row) return null;
  // An unsigned release on changed terms would read lapsed once signed: open none (`openWaiverInThread` starts fresh).
  if (row.status === "pending") {
    const template = await getCurrentWaiverTemplate(db, input.shopId);
    if (
      !template ||
      row.templateId !== template.id ||
      row.templateVersion !== template.version ||
      row.templateGeneration !== template.materialGeneration
    ) {
      return null;
    }
  }
  const key: ThreadWaiverKey = Object.freeze({
    kind: "thread",
    via,
    shopId: input.shopId,
    bookingId: input.bookingId,
    recordId: row.id,
  });
  issuedThreadKeys.add(key);
  return key;
}

/** Whether the thread's release was signed and waits on a physician (its receipt has the doctor's page). */
export async function threadWaiverAwaitsPhysician(
  db: DbExecutor,
  input: { shopId: string; bookingId: string },
): Promise<boolean> {
  const key = await threadWaiverKey(db, input);
  if (!key) return false;
  const state = await getWaiverForToken(db, key);
  if (state.state !== "completed" || !isUnresolvedMedicalHold(state.record)) return false;
  // Only a real physician referral: a hold whose doctor's form is already with
  // the shop, or one the shop reviews itself, has no doctor's page to open.
  const { record } = state;
  if (record.diverMedicalFormSentAt || !record.medicalAnswers) return false;
  if (calculateMedicalResult(record.medicalAnswers).status !== "physician_review") return false;
  return doctorPageOpen(db, record);
}

/** The record a key reaches while it is still that seat's or link's; a spent link reaches only its own receipt. */
async function currentRecordForToken(db: DbExecutor, key: WaiverKey, now = nowDate()) {
  if (key.kind === "thread") {
    if (!issuedThreadKeys.has(key)) return null;
    return seatRecord(db, key);
  }
  if (!issuedLinkKeys.has(key)) return null;
  const link = await standingLink(db, key, now);
  if (!link) return null;
  const record = key.bookingId
    ? await seatRecord(db, { ...key, bookingId: key.bookingId })
    : await seatlessRecord(db, key);
  if (!record || (link.usedAt ? record.status === "pending" : record.status !== "pending"))
    return null;
  return record;
}

/** A seatless release re-read by id: still this shop's, still seatless, not superseded. */
async function seatlessRecord(db: DbExecutor, key: { shopId: string; recordId: string }) {
  const [record] = await db
    .select()
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.id, key.recordId),
        eq(waiverRecords.shopId, key.shopId),
        isNull(waiverRecords.bookingId),
        isNull(waiverRecords.supersededAt),
      ),
    )
    .limit(1);
  return record;
}

/** The record a seat key pins, re-read inside the lock: still this person's, not cancelled, not held. */
async function seatRecord(
  db: DbExecutor,
  key: { shopId: string; bookingId: string; recordId: string },
) {
  const [record] = await db
    .select(getTableColumns(waiverRecords))
    .from(waiverRecords)
    .innerJoin(
      bookings,
      and(
        eq(bookings.id, waiverRecords.bookingId),
        eq(bookings.shopId, waiverRecords.shopId),
        eq(bookings.personId, waiverRecords.personId),
      ),
    )
    .where(
      and(
        eq(waiverRecords.id, key.recordId),
        eq(waiverRecords.shopId, key.shopId),
        eq(waiverRecords.bookingId, key.bookingId),
        isNull(waiverRecords.supersededAt),
        seatNotCancelled,
        isNull(bookings.identityUnconfirmedAt),
      ),
    )
    .limit(1);
  return record ?? null;
}

/** The link behind a key while it stands (purpose, release, shop, unrevoked, unexpired); a spent one stands for the receipt. */
async function standingLink(db: DbExecutor, key: LinkWaiverKey, now: Date) {
  const [link] = await db
    .select({ usedAt: capabilities.usedAt })
    .from(capabilities)
    .where(
      and(
        eq(capabilities.purpose, key.purpose),
        eq(capabilities.tokenHash, hashBearerToken(key.token)),
        eq(capabilities.shopId, key.shopId),
        eq(capabilities.waiverRecordId, key.recordId),
        isNull(capabilities.revokedAt),
        gt(capabilities.expiresAt, now),
      ),
    )
    .limit(1);
  return link ?? null;
}

/**
 * What `/waivers/<token>` opens (ADR 20261105-waiver-folds-into-the-thread): a counter link its current release,
 * a release link only a seatless release; null otherwise. The first phone to save claims a counter link
 * (`claimCounterLink`), and only it is shown saved medical answers.
 */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function waiverLinkDoor(
  db: DbExecutor,
  token: string,
  options: { device?: string; now?: Date } = {},
): Promise<WaiverLinkDoor> {
  if (token.length === 0) return null;
  const now = options.now ?? nowDate();
  const link = await verifiedCounterDoor(db, token);
  if (link) {
    const key = await linkWaiverKey(db, "counter", link, token, now);
    if (!key) return null;
    const claim = await capabilityClaim(db, {
      purpose: "waiver_link",
      token,
      device: options.device,
    });
    return { door: "counter", key, ownDevice: claim === "this_device" };
  }
  const release = await verifyCapability(db, { purpose: "release_link", token });
  if (!release) return null;
  const key = await linkWaiverKey(
    db,
    "release",
    { ...release, purpose: "release_link" },
    token,
    now,
  );
  if (!key || key.bookingId !== null) return null;
  return { door: "release", key };
}

/** A counter code that closed unsigned: the page names the shop and nothing else. Null otherwise. */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function closedCounterCode(
  db: DbExecutor,
  token: string,
  now: Date = nowDate(),
): Promise<{ shopId: string } | null> {
  if (token.length === 0) return null;
  const link = await verifyCapability(db, { purpose: "waiver_link", token });
  if (!link || link.usedAt) return null;
  const closed = link.revokedAt !== null || !link.expiresAt || link.expiresAt <= now;
  return closed ? { shopId: link.shopId } : null;
}

export type WaiverLinkDoor =
  /** `ownDevice`: this phone saved through the code first, so it may see what it saved. */
  | { door: "counter"; key: CounterWaiverKey; ownDevice: boolean }
  | { door: "release"; key: LinkWaiverKey }
  | null;

/** The counter link a token names. */
async function verifiedCounterDoor(
  db: DbExecutor,
  token: string,
): Promise<(VerifiedCapability<"waiver_link"> & { purpose: "waiver_link" }) | null> {
  const link = await verifyCapability(db, { purpose: "waiver_link", token });
  return link ? { ...link, purpose: "waiver_link" } : null;
}

/** The first phone to save claims a counter link: its cookie secret, or null when claimed or dead. */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function claimCounterLink(
  db: DbExecutor,
  token: string,
  now: Date = nowDate(),
): Promise<string | null> {
  if (token.length === 0) return null;
  const link = await verifiedCounterDoor(db, token);
  if (!link || !(await linkWaiverKey(db, "counter", link, token, now))) return null;
  return claimCapability(db, { purpose: "waiver_link", token, now });
}

/** The key a live link makes, or null: the release must still be the one opened, on current terms while unsigned. */
async function linkWaiverKey<Kind extends LinkWaiverKey["kind"]>(
  db: DbExecutor,
  kind: Kind,
  link: VerifiedCapability<LinkPurpose> & { purpose: LinkPurpose },
  token: string,
  now: Date,
): Promise<(LinkWaiverKey & { readonly kind: Kind }) | null> {
  if (link.revokedAt || !link.expiresAt || link.expiresAt <= now) return null;
  const [record] = await db
    .select({
      id: waiverRecords.id,
      bookingId: waiverRecords.bookingId,
      status: waiverRecords.status,
      supersededAt: waiverRecords.supersededAt,
      templateId: waiverRecords.templateId,
      templateVersion: waiverRecords.templateVersion,
      templateGeneration: waiverRecords.templateGeneration,
    })
    .from(waiverRecords)
    .where(and(eq(waiverRecords.id, link.subjectId), eq(waiverRecords.shopId, link.shopId)))
    .limit(1);
  if (!record || record.supersededAt) return null;
  // A link opens only the receipt of the signature that spent it (security review).
  if (link.usedAt ? record.status === "pending" : record.status !== "pending") return null;
  if (record.bookingId) {
    // Still the seat's current release, for the person who holds it now, on
    // the shop's current terms: the thread's own rule.
    const current = await threadWaiverKey(db, {
      shopId: link.shopId,
      bookingId: record.bookingId,
    });
    if (current?.recordId !== record.id) return null;
  } else if (record.status === "pending") {
    // An unsigned release on changed terms opens nothing; the next send opens a fresh one.
    const template = await getCurrentWaiverTemplate(db, link.shopId);
    if (
      !template ||
      record.templateId !== template.id ||
      record.templateVersion !== template.version ||
      record.templateGeneration !== template.materialGeneration
    )
      return null;
  }
  const key = Object.freeze({
    kind,
    purpose: link.purpose,
    shopId: link.shopId,
    bookingId: record.bookingId,
    recordId: record.id,
    token,
    linkId: link.id,
    expiresAt: link.expiresAt,
  });
  issuedLinkKeys.add(key);
  return key;
}

/** A bearer token reveals only its own record and is rejected on expiry/supersession. */
export async function getWaiverForToken(
  db: DbExecutor,
  token: WaiverKey,
  now: Date = nowDate(),
): Promise<TokenWaiverState> {
  const record = await currentRecordForToken(db, token, now);
  if (!record) return { state: "unavailable" };
  if (record.status !== "pending") {
    return { state: "completed", record };
  }
  // A held seat (`identity_unconfirmed_at`) is reached by no key until the desk confirms who it is.
  return { state: "available", record, draft: await readWaiverDraft(db, draftDoorOf(token)) };
}

/** The draft a key reads and writes: the thread's (shared with a party lead) or one link's. */
function draftDoorOf(token: WaiverKey): DraftDoor {
  const base = { shopId: token.shopId, recordId: token.recordId };
  if (token.kind === "thread") return { ...base, door: "thread", linkId: null };
  return { ...base, door: token.kind, linkId: token.linkId };
}

/**
 * The seatless release behind a dead release link, for the rescue card (which mails a fresh link to the contact
 * on file). Never a counter link, a live link or a signed release; the record is for context only.
 */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function staleWaiverRecordForToken(
  db: DbExecutor,
  token: string,
  now: Date = nowDate(),
): Promise<typeof waiverRecords.$inferSelect | null> {
  if (token.length === 0) return null;
  const link = await verifyCapability(db, { purpose: "release_link", token });
  if (!link) return null;
  const [record] = await db
    .select()
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.id, link.subjectId),
        eq(waiverRecords.shopId, link.shopId),
        isNull(waiverRecords.bookingId),
      ),
    )
    .limit(1);
  if (record?.status !== "pending" || record.anonymizedAt) return null;
  const linkLive = !link.revokedAt && !link.usedAt && link.expiresAt && link.expiresAt > now;
  if (linkLive && !record.supersededAt) return null;
  return record;
}

type SaveWaiverDraftInput = {
  signerName?: string;
  acknowledged: boolean;
  medicalAnswers: MedicalAnswers;
  /** The guardian section as typed, for a parent who comes back to the link. */
  guardian?: DraftGuardian;
  /** Shop answers by question id; kept only when valid for the record's template version. Omitted leaves the draft. */
  shopAnswers?: Readonly<Record<string, string>>;
  /** The crew medical alert as typed; omitted leaves the draft. */
  medicalAlert?: string;
  emergencyContact?: EmergencyContactInput;
  now?: Date;
};

export async function recordWaiverDraft(
  db: AppDb,
  token: WaiverKey,
  input: SaveWaiverDraftInput,
): Promise<boolean> {
  const initial = await currentRecordForToken(db, token, input.now);
  if (!initial) return false;
  return db.transaction(async (tx) => {
    if (await lockWaiverForWriting(tx, initial)) return false;
    return saveWaiverDraftLocked(tx, token, input);
  });
}

async function saveWaiverDraftLocked(
  db: DbExecutor,
  token: WaiverKey,
  input: SaveWaiverDraftInput,
): Promise<boolean> {
  const state = await getWaiverForToken(db, token, input.now);
  if (state.state !== "available") return false;
  const now = input.now ?? nowDate();
  const shopAnswers = input.shopAnswers;
  const draftShopAnswers =
    shopAnswers === undefined
      ? undefined
      : draftShopAnswersFrom(
          await getWaiverTemplateQuestions(db, state.record.shopId, state.record.templateId),
          (id) => shopAnswers[id],
        );
  // Template-question reads can wait on I/O; the bearer must still be live
  // at the write even though its row stayed locked throughout.
  if ((await getWaiverForToken(db, token, input.now ?? nowDate())).state !== "available")
    return false;
  const saved = await markWaiverStarted(db, recordKeyOf(state.record), now);
  if (saved)
    await recordDoorDraft(db, draftDoorOf(token), {
      signerName: input.signerName?.trim() || null,
      acknowledged: input.acknowledged,
      medicalAnswers: input.medicalAnswers,
      guardian: input.guardian,
      shopAnswers: draftShopAnswers,
      medicalAlert:
        input.medicalAlert === undefined ? undefined : readDraftMedicalAlert(input.medicalAlert),
      now,
    });
  if (saved && input.emergencyContact) {
    if (state.record.bookingId)
      await saveEmergencyContact(db, state.record.bookingId, input.emergencyContact);
    else
      await recordPersonEmergencyContact(db, {
        shopId: state.record.shopId,
        personId: state.record.personId,
        ...input.emergencyContact,
      });
  }
  return Boolean(saved);
}

export type CompleteWaiverOutcome =
  | { ok: true; status: "completed" | "medical_review"; idempotent: boolean }
  | {
      ok: false;
      /** A required shop answer is blank or malformed; shop questions never gate (dive-domain review B1). */
      reason: "invalid_shop_answers";
      /** The first refused question in the shop's order, for the page to ring. */
      questionId: string;
    }
  | {
      ok: false;
      reason:
        | "unavailable"
        | "invalid_signature"
        | "name_mismatch"
        | "invalid_medical"
        /** Too long or holds a control character; the alert never gates. */
        | "invalid_medical_alert"
        /** The diver is a minor on the signing day and no guardian section came with the signature. */
        | "guardian_required"
        /** A minor signing on a door the desk never vouched a guardian for. */
        | "guardian_at_counter"
        /** A guardian section came, and it is not a signature: no consent, no relationship, no email, or the diver's own name. */
        | "guardian_invalid"
        /** The booking is a held seat: nothing is signed onto the matched record until the desk confirms. */
        | "identity_unconfirmed"
        /** A counter link's release was already signed; answers not saved (attacker review S1). */
        | "already_signed"
        /** Signed through another door first; answers not saved, trail notes `waiver_answers_after_signing`. */
        | "signed_elsewhere";
    };

/** Local part, `@`, domain with a dot. */
const GUARDIAN_EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type GuardianInput = {
  name: string;
  relationship: string;
  email: string;
  agreed: boolean;
};

/** The guardian evidence to write, or why not; a co-signer with the diver's own name is refused. */
function guardianEvidence(
  guardian: GuardianInput,
  diverFullName: string,
  now: Date,
):
  | {
      ok: true;
      name: string;
      relationship: GuardianRelationship;
      /** Null when the family gave none — the column is nullable. */
      email: string | null;
      method: string;
      consentedAt: Date;
      signedAt: Date;
    }
  | { ok: false } {
  const evidence = localTypedConsentProvider.capture({
    signerName: guardian.name,
    agreed: guardian.agreed,
    signedAt: now,
  });
  if (!evidence) return { ok: false };
  if (!isGuardianRelationship(guardian.relationship)) return { ok: false };
  const email = toEmailOrNull(guardian.email);
  // Optional, but a malformed address is refused, never stored silently as null.
  if (email !== null && !GUARDIAN_EMAIL_SHAPE.test(email)) return { ok: false };
  // The online path has no namesake exception: unlike paper, nobody watched two people sign.
  if (personNamesMatch(evidence.signerName, diverFullName)) return { ok: false };
  return {
    ok: true,
    name: evidence.signerName,
    relationship: guardian.relationship,
    email,
    method: evidence.method,
    consentedAt: evidence.consentedAt,
    signedAt: evidence.signedAt,
  };
}

function completedStatus(
  status: typeof waiverRecords.$inferSelect.status,
): "completed" | "medical_review" {
  return status === "medical_review" ? "medical_review" : "completed";
}

/** Optional emergency contact captured alongside the waiver, stored on the person. */
export type EmergencyContactInput = { name?: string; phone?: string };

/** Write the emergency contact as a pair or not at all (`readEmergencyContact`); blanks never wipe. Reached via the booking. */
async function saveEmergencyContact(
  db: DbExecutor,
  bookingId: string,
  contact: EmergencyContactInput,
): Promise<void> {
  const submitted = readEmergencyContact(contact);
  if (submitted.kind !== "pair") return;
  const patch: Partial<typeof peopleWithRemoved.$inferInsert> = {
    emergencyContactName: submitted.name,
    emergencyContactPhone: submitted.phone,
  };
  const [booking] = await db
    .select({ personId: bookings.personId, identityUnconfirmedAt: bookings.identityUnconfirmedAt })
    .from(bookings)
    .where(eq(bookings.id, bookingId))
    .limit(1);
  // A held seat's link may be in someone else's hands: never write onto the
  // diver record it was matched to until staff confirm who it is.
  if (!booking || booking.identityUnconfirmedAt) return;
  await db.update(peopleWithRemoved).set(patch).where(eq(peopleWithRemoved.id, booking.personId));
}

/** The contact the bearer page may show; blank and `held` on a held seat (`identity_unconfirmed_at`). */
export async function getEmergencyContactForBearer(
  db: AppDb,
  shopId: string,
  bookingId: string,
): Promise<{ name: string | null; phone: string | null; held: boolean } | null> {
  const [row] = await db
    .select({
      name: peopleWithRemoved.emergencyContactName,
      phone: peopleWithRemoved.emergencyContactPhone,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  if (!row) return null;
  if (row.identityUnconfirmedAt) return { name: null, phone: null, held: true };
  return { name: row.name, phone: row.phone, held: false };
}

/** The same person-level contact read used by a waiver with no booking. */
export async function getEmergencyContactForPerson(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<{ name: string | null; phone: string | null } | null> {
  const [row] = await db
    .select({
      name: peopleWithRemoved.emergencyContactName,
      phone: peopleWithRemoved.emergencyContactPhone,
    })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.id, personId), eq(peopleWithRemoved.shopId, shopId)))
    .limit(1);
  return row ?? null;
}

/** Save a booking diver's emergency contact, shop-scoped; pair-or-nothing (`readEmergencyContact`), false when refused. */
export async function recordBookingEmergencyContact(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    name?: string;
    phone?: string;
    /** A bearer on a held seat never writes the matched record; staff write the seat's own contact. */
    actor: "bearer" | "staff";
  },
): Promise<boolean> {
  const submitted = readEmergencyContact(input);
  if (submitted.kind !== "pair") return false;
  const patch: Partial<typeof peopleWithRemoved.$inferInsert> = {
    emergencyContactName: submitted.name,
    emergencyContactPhone: submitted.phone,
  };
  const [booking] = await db
    .select({ personId: bookings.personId, identityUnconfirmedAt: bookings.identityUnconfirmedAt })
    .from(bookings)
    .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  if (!booking) return false;
  if (booking.identityUnconfirmedAt) {
    if (input.actor === "bearer") return false;
    // A held seat's contact goes on the booking, never the matched record.
    const [held] = await db
      .update(bookings)
      .set({
        heldEmergencyContactName: submitted.name,
        heldEmergencyContactPhone: submitted.phone,
      })
      .where(
        and(
          eq(bookings.id, input.bookingId),
          eq(bookings.shopId, input.shopId),
          isNotNull(bookings.identityUnconfirmedAt),
        ),
      )
      .returning({ id: bookings.id });
    return Boolean(held);
  }
  const [updated] = await db
    .update(peopleWithRemoved)
    .set(patch)
    // Shop restated: the read proved the booking is this shop's, not that its `person_id` is (bearer-reached write).
    .where(
      and(eq(peopleWithRemoved.id, booking.personId), eq(peopleWithRemoved.shopId, input.shopId)),
    )
    .returning({ id: peopleWithRemoved.id });
  return Boolean(updated);
}

/** Person-level emergency contact without a booking; pair-or-nothing. */
export async function recordPersonEmergencyContact(
  db: DbExecutor,
  input: { shopId: string; personId: string; name?: string; phone?: string },
): Promise<boolean> {
  const submitted = readEmergencyContact(input);
  if (submitted.kind !== "pair") return false;
  const patch: Partial<typeof peopleWithRemoved.$inferInsert> = {
    emergencyContactName: submitted.name,
    emergencyContactPhone: submitted.phone,
  };
  const [updated] = await db
    .update(peopleWithRemoved)
    .set(patch)
    .where(
      and(eq(peopleWithRemoved.id, input.personId), eq(peopleWithRemoved.shopId, input.shopId)),
    )
    .returning({ id: peopleWithRemoved.id });
  return Boolean(updated);
}

type CompleteWaiverInput = {
  signerName: string;
  agreed: boolean;
  medicalAnswers: MedicalAnswers;
  emergencyContact?: EmergencyContactInput;
  /** The guardian's half; required for a minor on the signing day, ignored for an adult. */
  guardian?: GuardianInput;
  /** Shop answers by id; questions come from the record's own template version (dive-domain review B1). */
  shopAnswers?: Readonly<Record<string, string>>;
  /** The crew medical alert as typed; stored trimmed, blank as null; nothing reads what it says. */
  medicalAlert?: string;
  now?: Date;
};

async function lockWaiverForWriting(
  tx: DbExecutor,
  initial: typeof waiverRecords.$inferSelect,
): Promise<"unavailable" | "identity_unconfirmed" | null> {
  // Erasure and person merge take the matching exclusive lock before rows.
  await lockBoardingCertificationEvidence(tx, initial.shopId, "boarding");
  // Person before booking, the same lock order as link issuers and provider sends.
  const [person] = await tx
    .select({
      id: peopleWithRemoved.id,
      anonymizedAt: peopleWithRemoved.anonymizedAt,
      mergedIntoPersonId: peopleWithRemoved.mergedIntoPersonId,
    })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(eq(peopleWithRemoved.id, initial.personId), eq(peopleWithRemoved.shopId, initial.shopId)),
    )
    // diveday:allow-update-lock: the signer and guardian facts must not change while the signature is recorded.
    .for("update")
    .limit(1);
  if (!person || person.anonymizedAt || person.mergedIntoPersonId) return "unavailable";
  if (initial.bookingId) {
    const [seat] = await lockSeatRows(
      tx
        .select({
          personId: bookings.personId,
          identityUnconfirmedAt: bookings.identityUnconfirmedAt,
        })
        .from(bookings)
        .where(and(eq(bookings.id, initial.bookingId), eq(bookings.shopId, initial.shopId))),
    );
    if (!seat || seat.personId !== initial.personId) return "unavailable";
    if (seat.identityUnconfirmedAt) return "identity_unconfirmed";
  }
  const [record] = await tx
    .select()
    .from(waiverRecords)
    .where(and(eq(waiverRecords.id, initial.id), eq(waiverRecords.shopId, initial.shopId)))
    .for("update")
    .limit(1);
  if (
    !record ||
    record.supersededAt ||
    record.personId !== initial.personId ||
    record.bookingId !== initial.bookingId
  )
    return "unavailable";
  return null;
}

export async function completeWaiver(
  db: AppDb,
  token: WaiverKey,
  input: CompleteWaiverInput,
): Promise<CompleteWaiverOutcome> {
  const initial = await currentRecordForToken(db, token, input.now);
  if (!initial) return closedOutcome(db, token, input.now);
  const outcome = await db.transaction(async (tx): Promise<CompleteWaiverOutcome> => {
    const refusal = await lockWaiverForWriting(tx, initial);
    if (refusal) return { ok: false, reason: refusal };
    // The underlying and outer expiry are both checked by the locked reader.
    return completeWaiverLocked(tx, token, input);
  });
  if (outcome.ok && !outcome.idempotent)
    await publishManifestEventsForPerson(db, initial.shopId, initial.personId);
  return outcome;
}

async function completeWaiverLocked(
  db: DbExecutor,
  token: WaiverKey,
  input: CompleteWaiverInput,
): Promise<CompleteWaiverOutcome> {
  const now = input.now ?? nowDate();
  const evidence = localTypedConsentProvider.capture({
    signerName: input.signerName,
    agreed: input.agreed,
    signedAt: now,
  });
  if (!evidence) return { ok: false, reason: "invalid_signature" };

  const state = await getWaiverForToken(db, token, now);
  if (state.state === "unavailable") return closedOutcome(db, token, now);
  if (state.state === "completed") return signedOutcome(db, token, state.record.status, now);

  // The typed name is the signature: `personNamesMatch` tolerates case, accents, order and an initial,
  // and refuses a changed name token. Refused before the record is touched, so the link stays signable.
  const [signer] = await db
    .select({ fullName: peopleWithRemoved.fullName, dateOfBirth: peopleWithRemoved.dateOfBirth })
    .from(includingRemoved(peopleWithRemoved))
    .where(eq(peopleWithRemoved.id, state.record.personId))
    .limit(1);
  if (!signer || !personNamesMatch(evidence.signerName, signer.fullName)) {
    return { ok: false, reason: "name_mismatch" };
  }

  // A minor needs a guardian co-signature (ADR 20260907-guardian-co-signature), judged on the shop's day from the
  // birth date on file, never the form. Refused before the record is touched.
  const timezone = await shopTimezone(db, state.record.shopId);
  const minor = guardianSignatureRequired(
    signer.dateOfBirth,
    signingDate(now, timezone),
    // The booker's "Under 18" on this release's seat, read where the page
    // reads it, so the two can never disagree about asking.
    await seatMinorDeclared(db, state.record, now),
  );
  let guardian: ReturnType<typeof guardianEvidence> | null = null;
  // A minor on a counter door needs the desk's word that a guardian is here, given for this code.
  if (minor && isCounterKey(token) && !(await deskSawGuardian(db, token, state.record.personId)))
    return { ok: false, reason: "guardian_at_counter" };
  // A mailed link to a minor whose contact a party lead typed cannot prove a guardian.
  if (minor && (await releaseKeyLeadTyped(db, token, state.record.personId)))
    return { ok: false, reason: "guardian_at_counter" };
  if (minor) {
    if (!input.guardian) return { ok: false, reason: "guardian_required" };
    guardian = guardianEvidence(input.guardian, signer.fullName, now);
    if (!guardian.ok) return { ok: false, reason: "guardian_invalid" };
  }

  // Every applicable question must be answered. `requireCurrent`: a retired version stays readable but never
  // takes a new signature.
  const medicalValidation = validateMedicalAnswers(input.medicalAnswers, { requireCurrent: true });
  if (!medicalValidation.ok) {
    return { ok: false, reason: "invalid_medical" };
  }
  // Shop questions come from the version the link was issued under; refused before the record is touched.
  // No answer reaches the status or the medical review.
  const questions = await getWaiverTemplateQuestions(
    db,
    state.record.shopId,
    state.record.templateId,
  );
  const submittedShopAnswers = input.shopAnswers ?? {};
  const shopAnswers = buildShopAnswers(questions, (id) =>
    Object.hasOwn(submittedShopAnswers, id) ? submittedShopAnswers[id] : null,
  );
  if (!shopAnswers.ok) {
    return { ok: false, reason: "invalid_shop_answers", questionId: shopAnswers.questionId };
  }
  // The medical alert is refused only for its shape; `needsMedicalReview` never reads it.
  const medicalAlert = readMedicalAlert(input.medicalAlert);
  if (!medicalAlert.ok) return { ok: false, reason: "invalid_medical_alert" };
  const medicalReviewRequired = needsMedicalReview(input.medicalAnswers);
  const status = medicalReviewRequired ? ("medical_review" as const) : ("completed" as const);
  // The questionnaire and template reads above can wait past either the
  // wrapper's or the underlying link's expiry. Recheck at the write boundary.
  const atWrite = await getWaiverForToken(db, token, input.now ?? nowDate());
  if (atWrite.state === "unavailable") return closedOutcome(db, token, input.now ?? nowDate());
  if (atWrite.state === "completed")
    return signedOutcome(db, token, atWrite.record.status, input.now ?? nowDate());
  // The link is spent in this transaction; a refusal below rolls the spend back.
  if (token.kind !== "thread") {
    const spent = await spendCapability(db, {
      purpose: token.purpose,
      token: token.token,
      now: input.now ?? nowDate(),
      alsoRequire: and(
        eq(capabilities.shopId, token.shopId),
        eq(capabilities.waiverRecordId, token.recordId),
      ),
    });
    if (!spent) return { ok: false, reason: "unavailable" };
  }
  const saved = await signPendingWaiver(db, recordKeyOf(state.record), {
    status,
    signedName: evidence.signerName,
    signatureMethod: evidence.method,
    consentedAt: evidence.consentedAt,
    signedAt: evidence.signedAt,
    medicalAnswers: input.medicalAnswers,
    medicalReviewRequired,
    // In the same pending-guarded update as the signature, so the seal
    // below covers it. Null exactly when the version asked nothing.
    shopAnswers: shopAnswers.snapshot,
    // Sealed with the signature only when there is one (`signedMetadata`).
    medicalAlert: medicalAlert.value,
    // Which kind of door signed, sealed with the signature.
    signedVia: signedViaFor(token),
    completedAt: now,
    // The guardian's half, on a minor's release only.
    ...(guardian?.ok
      ? {
          guardianName: guardian.name,
          guardianRelationship: guardian.relationship,
          guardianEmail: guardian.email,
          guardianSignatureMethod: guardian.method,
          guardianConsentedAt: guardian.consentedAt,
          guardianSignedAt: guardian.signedAt,
        }
      : {}),
  });
  if (saved) {
    // Drafts go with the signature: a draft of a signed release is a second copy of medical data.
    await clearWaiverDrafts(db, state.record.shopId, [saved.id]);
    const sealed = {
      ...saved,
      integrityHash: computeWaiverIntegrityHash(saved),
      integrityVersion: WAIVER_INTEGRITY_VERSION_SIGNED,
    };
    await sealWaiverRecord(db, recordKeyOf(saved), sealed, now);
    if (input.emergencyContact) {
      if (state.record.bookingId) {
        await saveEmergencyContact(db, state.record.bookingId, input.emergencyContact);
      } else {
        await recordPersonEmergencyContact(db, {
          shopId: state.record.shopId,
          personId: state.record.personId,
          name: input.emergencyContact.name,
          phone: input.emergencyContact.phone,
        });
      }
    }
    return { ok: true, status: completedStatus(saved.status), idempotent: false };
  }

  // Another submit won the race. Do not overwrite its evidence; report that
  // stable result instead, which makes duplicate browser submits harmless.
  const current = await currentRecordForToken(db, token);
  if (current?.status === "completed" || current?.status === "medical_review")
    return signedOutcome(db, token, current.status, now);
  return closedOutcome(db, token, now);
}

/** A submit that found its release signed: `already_signed` via counter (attacker review S1), `signed_elsewhere` via another door, else the same door's repeat. */
async function signedOutcome(
  db: DbExecutor,
  token: WaiverKey,
  status: typeof waiverRecords.$inferSelect.status,
  now: Date,
): Promise<CompleteWaiverOutcome> {
  if (isCounterKey(token)) return { ok: false, reason: "already_signed" };
  if (await refuseSignedElsewhere(db, token, now)) return { ok: false, reason: "signed_elsewhere" };
  return { ok: true, status: completedStatus(status), idempotent: true };
}

/** A submit whose key reaches nothing: `signed_elsewhere` when another door signed first. */
async function closedOutcome(
  db: DbExecutor,
  token: WaiverKey,
  now: Date = nowDate(),
): Promise<CompleteWaiverOutcome> {
  return (await refuseSignedElsewhere(db, token, now))
    ? { ok: false, reason: "signed_elsewhere" }
    : { ok: false, reason: "unavailable" };
}

/** A key that still stands whose current release another door signed; returns ids only. */
async function signedThroughAnotherDoor(
  db: DbExecutor,
  key: WaiverKey,
  now: Date,
): Promise<{ shopId: string; personId: string; recordId: string } | null> {
  if (key.kind === "thread") {
    if (!issuedThreadKeys.has(key)) return null;
    const record = await seatRecord(db, key);
    // A release signed before the door was recorded names none: its repeat
    // keeps reporting the signature, as it always did.
    if (!record || record.status === "pending" || !record.signedVia) return null;
    if (record.signedVia === key.via) return null;
    return { shopId: record.shopId, personId: record.personId, recordId: record.id };
  }
  if (!issuedLinkKeys.has(key)) return null;
  return linkSignedElsewhere(db, key.token, now);
}

async function unspentLink(db: DbExecutor, token: string, now: Date) {
  if (token.length === 0) return null;
  const counter = await verifyCapability(db, { purpose: "waiver_link", token });
  const link = counter ?? (await verifyCapability(db, { purpose: "release_link", token }));
  return link && !link.usedAt && !link.revokedAt && link.expiresAt && link.expiresAt > now
    ? { shopId: link.shopId, subjectId: link.subjectId, counter: counter !== null }
    : null;
}

/** The same question asked by token alone, once the page's key no longer opens anything. */
async function linkSignedElsewhere(
  db: DbExecutor,
  token: string,
  now: Date,
): Promise<{ shopId: string; personId: string; recordId: string } | null> {
  const link = await unspentLink(db, token, now);
  if (!link) return null;
  const [record] = await db
    .select({
      id: waiverRecords.id,
      shopId: waiverRecords.shopId,
      personId: waiverRecords.personId,
      bookingId: waiverRecords.bookingId,
      status: waiverRecords.status,
    })
    .from(waiverRecords)
    .where(
      and(
        eq(waiverRecords.id, link.subjectId),
        eq(waiverRecords.shopId, link.shopId),
        isNull(waiverRecords.supersededAt),
        isNull(waiverRecords.anonymizedAt),
      ),
    )
    .limit(1);
  if (!record || record.status === "pending") return null;
  // A release link never names a seat's release (`waiverLinkDoor`).
  if (!link.counter && record.bookingId !== null) return null;
  return { shopId: record.shopId, personId: record.personId, recordId: record.id };
}

/** The shop of a link whose release another door signed, and nothing about the release. */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function signedElsewhereShop(
  db: DbExecutor,
  token: string,
  now: Date = nowDate(),
): Promise<{ shopId: string } | null> {
  const signed = await linkSignedElsewhere(db, token, now);
  return signed ? { shopId: signed.shopId } : null;
}

/** True when the key's release was signed elsewhere: trail notes it for the desk, nothing sent is saved. */
export async function refuseSignedElsewhere(
  db: DbExecutor,
  key: WaiverKey,
  now: Date = nowDate(),
): Promise<boolean> {
  const signed = await signedThroughAnotherDoor(db, key, now);
  return signed ? noteAnswersAfterSigning(db, signed) : false;
}

/** {@link refuseSignedElsewhere} for a link the action holds only as a token. */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function refuseLinkSignedElsewhere(
  db: DbExecutor,
  token: string,
  now: Date = nowDate(),
): Promise<boolean> {
  const signed = await linkSignedElsewhere(db, token, now);
  return signed ? noteAnswersAfterSigning(db, signed) : false;
}

/** The trail line, with the diver as actor (no staffer did this). */
async function noteAnswersAfterSigning(
  db: DbExecutor,
  signed: { shopId: string; personId: string; recordId: string },
): Promise<boolean> {
  await recordDiverActivity(db, {
    shopId: signed.shopId,
    personId: signed.personId,
    actorPersonId: signed.personId,
    code: "waiver_answers_after_signing",
    waiverRecordId: signed.recordId,
  });
  return true;
}

/** The desk's `waiver_counter_guardian_confirmed` line naming this release and this very code. */
async function deskSawGuardian(
  db: DbExecutor,
  key: CounterWaiverKey,
  personId: string,
): Promise<boolean> {
  const [line] = await db
    .select({ id: activityEvents.id })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.shopId, key.shopId),
        eq(activityEvents.code, "waiver_counter_guardian_confirmed"),
        eq(activityEvents.subjectPersonId, personId),
        sql`${activityEvents.params}->>'record' = ${key.recordId}`,
        sql`${activityEvents.params}->>'link' = ${key.linkId}`,
      ),
    )
    .limit(1);
  return Boolean(line);
}

/** A mailed release link whose contact a party lead typed (`personContactLeadTyped`). */
async function releaseKeyLeadTyped(
  db: DbExecutor,
  key: WaiverKey,
  personId: string,
): Promise<boolean> {
  if (key.kind !== "release" || key.bookingId !== null) return false;
  return personContactLeadTyped(db, key.shopId, personId);
}

/** A door that cannot sign this minor's release, said before the form rather than at Sign. */
export async function doorNeedsDeskGuardian(
  db: DbExecutor,
  key: LinkWaiverKey,
  now: Date = nowDate(),
): Promise<boolean> {
  const [signer] = await db
    .select({ personId: waiverRecords.personId, dateOfBirth: peopleWithRemoved.dateOfBirth })
    .from(waiverRecords)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, waiverRecords.personId),
    )
    .where(and(eq(waiverRecords.id, key.recordId), eq(waiverRecords.shopId, key.shopId)))
    .limit(1);
  if (!signer) return false;
  const minor = guardianSignatureRequired(
    signer.dateOfBirth,
    signingDate(now, await shopTimezone(db, key.shopId)),
    await seatMinorDeclared(
      db,
      { shopId: key.shopId, personId: signer.personId, bookingId: key.bookingId },
      now,
    ),
  );
  if (!minor) return false;
  if (isCounterKey(key)) return !(await deskSawGuardian(db, key, signer.personId));
  return releaseKeyLeadTyped(db, key, signer.personId);
}

function isCounterKey(token: WaiverKey): token is CounterWaiverKey {
  return token.kind === "counter";
}

/** The kind of door a key is, as the signature records it (`signed_via`). */
function signedViaFor(token: WaiverKey): WaiverSignedVia {
  if (token.kind === "thread") return token.via;
  return token.kind === "counter" ? "counter" : "release_link";
}
