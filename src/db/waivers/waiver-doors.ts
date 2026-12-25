import { and, desc, eq, getTableColumns, gt, isNull, sql } from "drizzle-orm";
import {
  capabilityClaim,
  claimCapability,
  type VerifiedCapability,
  verifyCapability,
} from "@/db/accounts/capabilities";
import type { DbExecutor } from "@/db/client";
import { recordDiverActivity } from "@/db/platform/operations";
import { unshownOrder } from "@/db/platform/query-helpers";
import {
  activityEvents,
  bookings,
  capabilities,
  includingRemoved,
  peopleWithRemoved,
  type WaiverDraft,
  type WaiverSignedVia,
  waiverRecords,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { hashBearerToken } from "@/lib/accounts/bearer-tokens";
import { guardianSignatureRequired, signingDate } from "@/lib/people/guardian";
import { nowDate } from "@/lib/time/clock";
import { calculateMedicalResult } from "@/lib/waivers/medical";
import { isUnresolvedMedicalHold } from "@/lib/waivers/waivers";
import { type DraftDoor, readWaiverDraft } from "./waiver-drafts";
import { personContactLeadTyped, seatMinorDeclared } from "./waiver-signing";
import { doctorPageOpen } from "./waivers-medical";
import { getCurrentWaiverTemplate, shopTimezone } from "./waivers-templates";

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
export async function currentRecordForToken(db: DbExecutor, key: WaiverKey, now = nowDate()) {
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
export function draftDoorOf(token: WaiverKey): DraftDoor {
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
export async function deskSawGuardian(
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
export async function releaseKeyLeadTyped(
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

export function isCounterKey(token: WaiverKey): token is CounterWaiverKey {
  return token.kind === "counter";
}

/** The kind of door a key is, as the signature records it (`signed_via`). */
export function signedViaFor(token: WaiverKey): WaiverSignedVia {
  if (token.kind === "thread") return token.via;
  return token.kind === "counter" ? "counter" : "release_link";
}
