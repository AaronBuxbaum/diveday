import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { DbExecutor } from "@/db/client";
import { isTransactionExecutor } from "@/db/platform/query-helpers";
import {
  bookingCapabilities,
  type bookingCapabilityPurpose,
  bookings,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { hashBearerToken } from "@/lib/accounts/bearer-tokens";
import { capabilityExpiryFor, seatAddressIsLeadTyped } from "@/lib/bookings/booking-capabilities";
import {
  bookingLinkToken,
  deploymentKeyring,
  parseVerifiedCapabilityToken,
} from "@/lib/bookings/booking-link-token";
import { DAY_MS, HOUR_MS, nowDate } from "@/lib/time/clock";

/**
 * Booking links (ADR 20261104-derived-booking-link-tokens): one live row per booking, purpose and audience;
 * the token `c<v>.<id>.<tag>` is an HMAC over it, so issuing is get-or-create and revoking the row retires it.
 * Every lookup goes through `rowMatchingToken` (the `bookingLinkDoor` lint rule enforces it).
 */

export type CapabilityPurpose = Exclude<
  (typeof bookingCapabilityPurpose.enumValues)[number],
  "returning_diver_receipt"
>;

export type IssuedCapability = { token: string; expiresAt: Date };

/** The browser may return from hosted checkout before this one-use receipt expires. */
const RETURNING_DIVER_RECEIPT_TTL_MS = 24 * HOUR_MS;

const RETURNING_DIVER_MEMORY_MS = 30 * DAY_MS;

const RETURNING_DIVER_RECEIPT_LOCK_TIMEOUT = "250ms";

const RETURNING_DIVER_RECEIPT_STATEMENT_TIMEOUT = "400ms";

export type IssuedReturningDiverReceipt = {
  receiptId: string;
  receiptOrder: string;
  memoryExpiresAt: number;
};

/**
 * The booking's live link for this purpose, or a new one; refused for another shop's, cancelled or erased.
 * Locks person then booking, erasure's order. Reused rows get the trip's expiry (at least a day out); stale-key or
 * expired rows are replaced. A `handoff` is never reused, so a ten-minute credential is never extended.
 */
export async function issueBookingCapability(
  // A transaction can be passed, so the readiness rescue checks and issues under one lock.
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    purpose: CapabilityPurpose;
    /** The subject observed by the caller; refuses a booking repointed since that read. */
    expectedPersonId?: string;
    expectedTripId?: string;
    now?: Date;
    /** A shorter life (the handoff); the trip-anchored expiry stays the ceiling. */
    expiresAt?: Date;
    /** The token only goes to the contact on file, never back to the browser (`booking_capabilities.delivered`). */
    delivered?: boolean;
  },
): Promise<IssuedCapability | null> {
  const now = input.now ?? nowDate();
  const issue = async (tx: DbExecutor) => {
    const [subject] = await tx
      .select({ personId: peopleWithRemoved.id, anonymizedAt: peopleWithRemoved.anonymizedAt })
      .from(bookings)
      .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
      .where(
        and(
          eq(bookings.id, input.bookingId),
          eq(bookings.shopId, input.shopId),
          ...(input.expectedPersonId ? [eq(bookings.personId, input.expectedPersonId)] : []),
        ),
      )
      .limit(1)
      .for("no key update", { of: peopleWithRemoved });
    if (!subject || subject.anonymizedAt) return null;
    const [booking] = await lockSeatRows(
      tx
        .select({
          id: bookings.id,
          personId: bookings.personId,
          tripId: bookings.tripId,
          status: bookings.status,
          contactTypedByLeadAt: bookings.contactTypedByLeadAt,
          claimedAt: bookings.claimedAt,
        })
        .from(bookings)
        .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId))),
    );
    if (
      !booking ||
      booking.personId !== subject.personId ||
      booking.status === "cancelled" ||
      (input.expectedPersonId && booking.personId !== input.expectedPersonId) ||
      (input.expectedTripId && booking.tripId !== input.expectedTripId) ||
      refusesDeliveredLink(input, booking)
    )
      return null;
    const [departure] = await tx
      .select({ endsAt: tripsWithDeleted.endsAt })
      .from(includingDeleted(tripsWithDeleted))
      .where(
        and(eq(tripsWithDeleted.id, booking.tripId), eq(tripsWithDeleted.shopId, input.shopId)),
      );
    if (!departure) return null;
    const tripBound = capabilityExpiryFor(departure.endsAt, now);
    const expiresAt = input.expiresAt && input.expiresAt < tripBound ? input.expiresAt : tripBound;
    const issued = await getOrCreateLiveLinks(tx, {
      shopId: input.shopId,
      purpose: input.purpose,
      delivered: input.delivered ?? false,
      now,
      seats: [{ bookingId: booking.id, expiresAt }],
    });
    return issued.get(booking.id) ?? null;
  };
  return isTransactionExecutor(db) ? issue(db) : db.transaction(issue);
}

/** No delivered readiness link to a minor's lead-typed address (`seatAddressIsLeadTyped`), refused under the booking lock. */
export function refusesDeliveredLink(
  input: { purpose: CapabilityPurpose; delivered?: boolean },
  seat: { contactTypedByLeadAt: Date | null; claimedAt: Date | null },
): boolean {
  return input.purpose === "readiness" && input.delivered === true && seatAddressIsLeadTyped(seat);
}

/** Shared get-or-create for locked bookings; `ON CONFLICT DO NOTHING` lets a concurrent issue win and both share its token. */
export async function getOrCreateLiveLinks(
  tx: DbExecutor,
  input: {
    shopId: string;
    purpose: CapabilityPurpose;
    delivered: boolean;
    now: Date;
    seats: ReadonlyArray<{ bookingId: string; expiresAt: Date }>;
  },
): Promise<Map<string, IssuedCapability>> {
  const issued = new Map<string, IssuedCapability>();
  if (input.seats.length === 0) return issued;
  const keyring = deploymentKeyring();
  // Before any write: a misconfigured `BOOKING_LINK_SECRET` fails the send
  // loudly instead of silently signing under another key.
  const signingVersion = keyring.signingVersion();
  const { purpose, delivered, now } = input;
  const bookingIds = input.seats.map((seat) => seat.bookingId);
  const liveScope = and(
    eq(bookingCapabilities.shopId, input.shopId),
    inArray(bookingCapabilities.bookingId, bookingIds),
    eq(bookingCapabilities.purpose, purpose),
    eq(bookingCapabilities.delivered, delivered),
    isNull(bookingCapabilities.revokedAt),
  );
  const live = await tx
    .select({
      id: bookingCapabilities.id,
      bookingId: bookingCapabilities.bookingId,
      keyVersion: bookingCapabilities.keyVersion,
      expiresAt: bookingCapabilities.expiresAt,
    })
    .from(bookingCapabilities)
    .where(liveScope)
    .orderBy(bookingCapabilities.id)
    .for("update");
  const liveByBooking = new Map(live.map((row) => [row.bookingId, row]));

  const retire: string[] = [];
  const moveExpiry = new Map<number, string[]>();
  const mint: Array<{ bookingId: string; expiresAt: Date }> = [];
  for (const seat of input.seats) {
    const row = liveByBooking.get(seat.bookingId);
    const reusable =
      row &&
      purpose !== "handoff" &&
      // Only a row under the signing key is handed out again: re-sending (and
      // extending) an older version would keep it alive after rotation.
      row.keyVersion === signingVersion &&
      // An expired row is never revived: a forwarded old link stays dead.
      row.expiresAt.getTime() > now.getTime();
    if (row && reusable && row.keyVersion !== null) {
      if (row.expiresAt.getTime() !== seat.expiresAt.getTime()) {
        const ids = moveExpiry.get(seat.expiresAt.getTime()) ?? [];
        moveExpiry.set(seat.expiresAt.getTime(), [...ids, row.id]);
      }
      issued.set(seat.bookingId, {
        token: bookingLinkToken({ id: row.id, keyVersion: row.keyVersion, purpose }, keyring),
        expiresAt: seat.expiresAt,
      });
      continue;
    }
    if (row) retire.push(row.id);
    mint.push(seat);
  }

  if (retire.length > 0) {
    await tx
      .update(bookingCapabilities)
      .set({ revokedAt: now })
      .where(and(inArray(bookingCapabilities.id, retire), isNull(bookingCapabilities.revokedAt)));
  }
  for (const [at, ids] of moveExpiry) {
    await tx
      .update(bookingCapabilities)
      .set({ expiresAt: new Date(at) })
      .where(inArray(bookingCapabilities.id, ids));
  }
  if (mint.length === 0) return issued;

  const inserted = await tx
    .insert(bookingCapabilities)
    .values(
      mint.map((seat) => ({
        shopId: input.shopId,
        bookingId: seat.bookingId,
        purpose,
        keyVersion: signingVersion,
        delivered,
        issuedAt: now,
        expiresAt: seat.expiresAt,
      })),
    )
    .onConflictDoNothing({
      target: [
        bookingCapabilities.bookingId,
        bookingCapabilities.purpose,
        bookingCapabilities.delivered,
      ],
      where: sql`"revoked_at" is null and "source_capability_id" is null`,
    })
    .returning({
      id: bookingCapabilities.id,
      bookingId: bookingCapabilities.bookingId,
      expiresAt: bookingCapabilities.expiresAt,
    });
  for (const row of inserted) {
    issued.set(row.bookingId, {
      token: bookingLinkToken({ id: row.id, keyVersion: signingVersion, purpose }, keyring),
      expiresAt: row.expiresAt,
    });
  }
  const raced = mint.filter((seat) => !issued.has(seat.bookingId)).map((seat) => seat.bookingId);
  if (raced.length === 0) return issued;
  const winners = await tx
    .select({
      id: bookingCapabilities.id,
      bookingId: bookingCapabilities.bookingId,
      keyVersion: bookingCapabilities.keyVersion,
      expiresAt: bookingCapabilities.expiresAt,
    })
    .from(bookingCapabilities)
    .where(
      and(
        eq(bookingCapabilities.shopId, input.shopId),
        inArray(bookingCapabilities.bookingId, raced),
        eq(bookingCapabilities.purpose, purpose),
        eq(bookingCapabilities.delivered, delivered),
        isNull(bookingCapabilities.revokedAt),
      ),
    );
  for (const row of winners) {
    if (row.keyVersion === null || !keyring.keyFor(row.keyVersion)) continue;
    issued.set(row.bookingId, {
      token: bookingLinkToken({ id: row.id, keyVersion: row.keyVersion, purpose }, keyring),
      expiresAt: row.expiresAt,
    });
  }
  return issued;
}

/** The live link a page may show, never minted: an anonymous GET writes nothing. */
export async function liveBookingLink(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    purpose: CapabilityPurpose;
    delivered: boolean;
    now?: Date;
  },
): Promise<string | null> {
  const now = input.now ?? nowDate();
  const [row] = await db
    .select({ id: bookingCapabilities.id, keyVersion: bookingCapabilities.keyVersion })
    .from(bookingCapabilities)
    .where(
      and(
        eq(bookingCapabilities.shopId, input.shopId),
        eq(bookingCapabilities.bookingId, input.bookingId),
        eq(bookingCapabilities.purpose, input.purpose),
        eq(bookingCapabilities.delivered, input.delivered),
        isNull(bookingCapabilities.revokedAt),
        gt(bookingCapabilities.expiresAt, now),
      ),
    )
    .limit(1);
  const keyring = deploymentKeyring();
  if (!row || row.keyVersion === null || !keyring.keyFor(row.keyVersion)) return null;
  return bookingLinkToken(
    { id: row.id, keyVersion: row.keyVersion, purpose: input.purpose },
    keyring,
  );
}

/** The browser-only proof for an opted-in booking, bound to the undelivered readiness capability; no PII stored. */
export async function issueReturningDiverReceipt(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    expectedPersonId: string;
    expectedTripId: string;
    redirectReadinessToken: string;
    deviceToken: string;
    deviceGeneration: string | null;
    now?: Date;
  },
): Promise<IssuedReturningDiverReceipt | null> {
  if (!/^[A-Za-z0-9_-]{40,128}$/.test(input.deviceToken)) return null;
  if (
    input.deviceGeneration !== null &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.deviceGeneration)
  )
    return null;
  const now = input.now ?? nowDate();
  const issue = async (tx: DbExecutor) => {
    // This optional path runs after the seat commits. Never let a held person,
    // booking or capability row trap the diver before the success redirect.
    await tx.execute(sql.raw(`set local lock_timeout = '${RETURNING_DIVER_RECEIPT_LOCK_TIMEOUT}'`));
    await tx.execute(
      sql.raw(`set local statement_timeout = '${RETURNING_DIVER_RECEIPT_STATEMENT_TIMEOUT}'`),
    );
    // Match the lock order used by normal capability minting and erasure:
    // person, booking, then capability rows.
    const [person] = await tx
      .select({ id: peopleWithRemoved.id })
      .from(bookings)
      .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, bookings.personId))
      .where(
        and(
          eq(bookings.id, input.bookingId),
          eq(bookings.shopId, input.shopId),
          eq(bookings.personId, input.expectedPersonId),
          eq(bookings.tripId, input.expectedTripId),
          seatNotCancelled,
          isNull(bookings.identityUnconfirmedAt),
          isNull(peopleWithRemoved.anonymizedAt),
          isNull(peopleWithRemoved.deletedAt),
          isNotNull(peopleWithRemoved.email),
          ne(peopleWithRemoved.email, ""),
        ),
      )
      .limit(1)
      .for("update", { of: peopleWithRemoved });
    if (!person) return null;

    const [booking] = await lockSeatRows(
      tx
        .select({
          status: bookings.status,
          tripStatus: tripsWithDeleted.status,
          tripDeletedAt: tripsWithDeleted.deletedAt,
        })
        .from(bookings)
        .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
        .where(
          and(
            eq(bookings.id, input.bookingId),
            eq(bookings.shopId, input.shopId),
            eq(bookings.personId, input.expectedPersonId),
            eq(bookings.tripId, input.expectedTripId),
          ),
        ),
      { of: bookings },
    );
    if (
      !booking ||
      booking.status === "cancelled" ||
      booking.tripStatus === "cancelled" ||
      booking.tripDeletedAt
    ) {
      return null;
    }

    const redirect = rowMatchingToken(input.redirectReadinessToken, "readiness");
    if (!redirect) return null;
    const [redirectCapability] = await tx
      .select({ id: bookingCapabilities.id, expiresAt: bookingCapabilities.expiresAt })
      .from(bookingCapabilities)
      .where(
        and(
          redirect,
          eq(bookingCapabilities.shopId, input.shopId),
          eq(bookingCapabilities.bookingId, input.bookingId),
          eq(bookingCapabilities.delivered, false),
          isNull(bookingCapabilities.revokedAt),
          gt(bookingCapabilities.expiresAt, now),
        ),
      )
      .limit(1)
      .for("update");
    if (!redirectCapability) return null;

    const expiresAt = new Date(
      Math.min(
        now.getTime() + RETURNING_DIVER_RECEIPT_TTL_MS,
        redirectCapability.expiresAt.getTime(),
      ),
    );
    const [receipt] = await tx
      .insert(bookingCapabilities)
      .values({
        shopId: input.shopId,
        bookingId: input.bookingId,
        purpose: "returning_diver_receipt",
        returningDeviceHash: hashBearerToken(input.deviceToken),
        returningDeviceGeneration: input.deviceGeneration,
        sourceCapabilityId: redirectCapability.id,
        issuedAt: now,
        expiresAt,
        delivered: false,
      })
      .returning({ id: bookingCapabilities.id, order: bookingCapabilities.returningOrder });
    if (receipt) {
      await tx
        .update(bookingCapabilities)
        .set({ revokedAt: now })
        .where(
          and(
            eq(bookingCapabilities.returningDeviceHash, hashBearerToken(input.deviceToken)),
            eq(bookingCapabilities.shopId, input.shopId),
            eq(bookingCapabilities.purpose, "returning_diver_receipt"),
            lte(bookingCapabilities.returningOrder, receipt.order),
            ne(bookingCapabilities.id, receipt.id),
            isNull(bookingCapabilities.revokedAt),
          ),
        );
    }
    return receipt
      ? {
          receiptId: receipt.id,
          receiptOrder: receipt.order.toString(),
          memoryExpiresAt: now.getTime() + RETURNING_DIVER_MEMORY_MS,
        }
      : null;
  };
  return isTransactionExecutor(db) ? issue(db) : db.transaction(issue);
}

/** Resolve an unacknowledged receipt without consuming it, for retry after navigation or a lost response. */
export async function readReturningDiverReceipt(
  db: DbExecutor,
  input: {
    deviceToken: string;
    deviceGeneration: string | null;
    expectedShopId: string;
    now?: Date;
  },
): Promise<{
  receiptId: string;
  receiptOrder: string;
  deviceGeneration: string | null;
  shopSlug: string;
  diver: { fullName: string; email: string };
  memoryExpiresAt: number;
} | null> {
  const now = input.now ?? nowDate();
  const resolve = async (tx: DbExecutor) => {
    const deviceHash = hashBearerToken(input.deviceToken);
    const [row] = await tx
      .select({
        receiptId: bookingCapabilities.id,
        bookingId: bookingCapabilities.bookingId,
        shopId: bookingCapabilities.shopId,
        sourceId: bookingCapabilities.sourceCapabilityId,
        issuedAt: bookingCapabilities.issuedAt,
        receiptOrder: bookingCapabilities.returningOrder,
        deviceGeneration: bookingCapabilities.returningDeviceGeneration,
        fullName: peopleWithRemoved.fullName,
        email: peopleWithRemoved.email,
        personId: peopleWithRemoved.id,
        shopSlug: shops.slug,
      })
      .from(bookingCapabilities)
      .innerJoin(
        bookings,
        and(
          eq(bookings.id, bookingCapabilities.bookingId),
          eq(bookings.shopId, bookingCapabilities.shopId),
        ),
      )
      .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, bookings.personId))
      .innerJoin(shops, eq(shops.id, bookingCapabilities.shopId))
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
      .where(
        and(
          eq(bookingCapabilities.returningDeviceHash, deviceHash),
          eq(bookingCapabilities.shopId, input.expectedShopId),
          eq(bookingCapabilities.purpose, "returning_diver_receipt"),
          input.deviceGeneration === null
            ? isNull(bookingCapabilities.returningDeviceGeneration)
            : eq(bookingCapabilities.returningDeviceGeneration, input.deviceGeneration),
          isNull(bookingCapabilities.revokedAt),
          gt(bookingCapabilities.expiresAt, now),
          seatNotCancelled,
          isNull(bookings.identityUnconfirmedAt),
          isNull(peopleWithRemoved.anonymizedAt),
          isNull(peopleWithRemoved.deletedAt),
          isNotNull(peopleWithRemoved.email),
          ne(peopleWithRemoved.email, ""),
          ne(tripsWithDeleted.status, "cancelled"),
          isNull(tripsWithDeleted.deletedAt),
        ),
      )
      .orderBy(desc(bookingCapabilities.returningOrder))
      .limit(1)
      .for("update", { of: peopleWithRemoved });
    if (!row?.sourceId || !row.email) return null;

    // Match the cancellation and erasure lock order, then recheck mutable
    // booking/trip state before releasing the lead identity to the browser.
    const [booking] = await lockSeatRows(
      tx
        .select({
          status: bookings.status,
          tripStatus: tripsWithDeleted.status,
          tripDeletedAt: tripsWithDeleted.deletedAt,
        })
        .from(bookings)
        .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
        .where(and(eq(bookings.id, row.bookingId), eq(bookings.shopId, row.shopId))),
      { of: bookings },
    );
    if (
      !booking ||
      booking.status === "cancelled" ||
      booking.tripStatus === "cancelled" ||
      booking.tripDeletedAt
    )
      return null;

    const [source] = await tx
      .select({ id: bookingCapabilities.id })
      .from(bookingCapabilities)
      .where(
        and(
          eq(bookingCapabilities.id, row.sourceId),
          eq(bookingCapabilities.bookingId, row.bookingId),
          eq(bookingCapabilities.shopId, row.shopId),
          eq(bookingCapabilities.purpose, "readiness"),
          eq(bookingCapabilities.delivered, false),
          isNull(bookingCapabilities.revokedAt),
          gt(bookingCapabilities.expiresAt, now),
        ),
      )
      .limit(1)
      .for("update");
    const [receipt] = await tx
      .select({
        id: bookingCapabilities.id,
        issuedAt: bookingCapabilities.issuedAt,
        returningOrder: bookingCapabilities.returningOrder,
        returningDeviceGeneration: bookingCapabilities.returningDeviceGeneration,
      })
      .from(bookingCapabilities)
      .where(
        and(
          eq(bookingCapabilities.id, row.receiptId),
          eq(bookingCapabilities.returningDeviceHash, deviceHash),
          eq(bookingCapabilities.bookingId, row.bookingId),
          eq(bookingCapabilities.shopId, row.shopId),
          eq(bookingCapabilities.purpose, "returning_diver_receipt"),
          eq(bookingCapabilities.sourceCapabilityId, row.sourceId),
          input.deviceGeneration === null
            ? isNull(bookingCapabilities.returningDeviceGeneration)
            : eq(bookingCapabilities.returningDeviceGeneration, input.deviceGeneration),
          isNull(bookingCapabilities.revokedAt),
          gt(bookingCapabilities.expiresAt, now),
        ),
      )
      .limit(1)
      .for("update");
    if (!source || !receipt) return null;
    return {
      receiptId: receipt.id,
      receiptOrder: receipt.returningOrder.toString(),
      deviceGeneration: receipt.returningDeviceGeneration,
      shopSlug: row.shopSlug,
      diver: { fullName: row.fullName, email: row.email },
      memoryExpiresAt: receipt.issuedAt.getTime() + RETURNING_DIVER_MEMORY_MS,
    };
  };
  return isTransactionExecutor(db) ? resolve(db) : db.transaction(resolve);
}

/** Acknowledge storage only after the browser confirms localStorage succeeded. */
export async function acknowledgeReturningDiverReceipt(
  db: DbExecutor,
  input: {
    deviceToken: string;
    expectedReceiptId: string;
    deviceGeneration: string | null;
    expectedShopId: string;
    now?: Date;
  },
): Promise<boolean> {
  const now = input.now ?? nowDate();
  const deviceHash = hashBearerToken(input.deviceToken);
  const [receipt] = await db
    .select({
      id: bookingCapabilities.id,
      shopId: bookingCapabilities.shopId,
      order: bookingCapabilities.returningOrder,
      revokedAt: bookingCapabilities.revokedAt,
    })
    .from(bookingCapabilities)
    .where(
      and(
        eq(bookingCapabilities.returningDeviceHash, deviceHash),
        eq(bookingCapabilities.id, input.expectedReceiptId),
        eq(bookingCapabilities.shopId, input.expectedShopId),
        eq(bookingCapabilities.purpose, "returning_diver_receipt"),
        input.deviceGeneration === null
          ? isNull(bookingCapabilities.returningDeviceGeneration)
          : eq(bookingCapabilities.returningDeviceGeneration, input.deviceGeneration),
        gt(bookingCapabilities.expiresAt, now),
      ),
    )
    .limit(1);
  if (!receipt) return false;
  if (receipt.revokedAt) return true; // idempotent after a lost acknowledgement response
  const latest = await readReturningDiverReceipt(db, {
    deviceToken: input.deviceToken,
    deviceGeneration: input.deviceGeneration,
    expectedShopId: input.expectedShopId,
    now,
  });
  if (latest?.receiptId !== receipt.id) return false;
  await db
    .update(bookingCapabilities)
    .set({ revokedAt: now })
    .where(
      and(
        eq(bookingCapabilities.returningDeviceHash, deviceHash),
        eq(bookingCapabilities.shopId, receipt.shopId),
        eq(bookingCapabilities.purpose, "returning_diver_receipt"),
        lte(bookingCapabilities.returningOrder, receipt.order),
        isNull(bookingCapabilities.revokedAt),
        gt(bookingCapabilities.expiresAt, now),
      ),
    );
  return true;
}

/** Revoke only the receipt currently held by this device for its cleared shop. */
export async function revokeReturningDiverReceipt(
  db: DbExecutor,
  input: {
    deviceToken: string;
    expectedShopId: string;
    previousDeviceGeneration: string | null;
    nextDeviceGeneration: string;
    now?: Date;
  },
): Promise<boolean> {
  const now = input.now ?? nowDate();
  if (!/^[A-Za-z0-9_-]{40,128}$/.test(input.deviceToken)) return false;
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      input.nextDeviceGeneration,
    )
  )
    return false;
  const deviceHash = hashBearerToken(input.deviceToken);
  const revoked = await db
    .update(bookingCapabilities)
    .set({ revokedAt: now, returningDeviceGeneration: input.nextDeviceGeneration })
    .where(
      and(
        eq(bookingCapabilities.returningDeviceHash, deviceHash),
        eq(bookingCapabilities.shopId, input.expectedShopId),
        eq(bookingCapabilities.purpose, "returning_diver_receipt"),
        input.previousDeviceGeneration === null
          ? isNull(bookingCapabilities.returningDeviceGeneration)
          : eq(bookingCapabilities.returningDeviceGeneration, input.previousDeviceGeneration),
        isNull(bookingCapabilities.revokedAt),
      ),
    )
    .returning({ id: bookingCapabilities.id });
  return revoked.length > 0;
}

export type BookingCapabilityContext = {
  bookingId: string;
  shopId: string;
  personId: string;
  tripId: string;
  tripEndsAt: Date;
  /** The token reached the bearer only through the contact on file. */
  delivered: boolean;
};

/** Bearer token to booking context, or null for every failure alike: no response may become an existence oracle. */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function verifyBookingCapability(
  db: DbExecutor,
  input: { token: string; purpose: CapabilityPurpose; now?: Date },
): Promise<BookingCapabilityContext | null> {
  const row = await liveCapabilityRow(db, input);
  if (!row) return null;
  // Fail closed on a since-cancelled booking even though nothing proactively
  // revoked this row.
  if (row.bookingStatus === "cancelled") return null;
  if (row.personAnonymizedAt) return null;
  if (row.personMerged) return null;
  // A called-off trip fails the link closed, as `issueWaiverRequest` does.
  if (row.tripStatus === "cancelled") return null;
  // A deleted departure is gone from every staff surface, so a link to it
  // reads as dead too, even while its status still says scheduled.
  if (row.tripDeletedAt) return null;
  return {
    bookingId: row.bookingId,
    shopId: row.capabilityShopId,
    personId: row.personId,
    tripId: row.tripId,
    tripEndsAt: row.tripEndsAt,
    delivered: row.delivered,
  };
}

/**
 * A live readiness link whose departure was called off, for a move ask only (`recordMoveAsk`). A separate door,
 * not a flag on `verifyBookingCapability`: every other check is as strict, and the departure must be cancelled.
 */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function verifyStrandedBookingCapability(
  db: DbExecutor,
  input: { token: string; now?: Date },
): Promise<{ bookingId: string; shopId: string } | null> {
  const row = await liveCapabilityRow(db, { ...input, purpose: "readiness" });
  if (!row) return null;
  if (row.bookingStatus === "cancelled") return null;
  if (row.personAnonymizedAt) return null;
  if (row.personMerged) return null;
  if (row.tripStatus !== "cancelled" || row.tripDeletedAt) return null;
  return { bookingId: row.bookingId, shopId: row.capabilityShopId };
}

/** The unrevoked, unexpired capability row a token names, with its booking and departure. */
async function liveCapabilityRow(
  db: DbExecutor,
  input: { token: string; purpose: CapabilityPurpose; now?: Date },
) {
  const now = input.now ?? nowDate();
  const matches = rowMatchingToken(input.token, input.purpose);
  if (!matches) return null;
  const [row] = await db
    .select({
      bookingId: bookingCapabilities.bookingId,
      capabilityShopId: bookingCapabilities.shopId,
      personId: bookings.personId,
      personAnonymizedAt: peopleWithRemoved.anonymizedAt,
      personMerged: isNotNull(peopleWithRemoved.mergedIntoPersonId),
      tripId: bookings.tripId,
      bookingStatus: bookings.status,
      tripStatus: tripsWithDeleted.status,
      tripEndsAt: tripsWithDeleted.endsAt,
      tripDeletedAt: tripsWithDeleted.deletedAt,
      delivered: bookingCapabilities.delivered,
    })
    .from(bookingCapabilities)
    .innerJoin(bookings, eq(bookings.id, bookingCapabilities.bookingId))
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(matches, isNull(bookingCapabilities.revokedAt), gt(bookingCapabilities.expiresAt, now)),
    )
    .limit(1);
  return row ?? null;
}

/** The one way from a token to a row: tag first (no query), then id, purpose and key version. Null means refuse. */
export function rowMatchingToken(token: string, purpose: CapabilityPurpose) {
  const parsed = parseVerifiedCapabilityToken(token, purpose);
  if (!parsed) return null;
  return and(
    eq(bookingCapabilities.id, parsed.id),
    eq(bookingCapabilities.purpose, purpose),
    eq(bookingCapabilities.keyVersion, parsed.version),
  );
}
