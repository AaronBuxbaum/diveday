import { and, eq, gte, inArray, isNotNull, isNull, lt, lte, or } from "drizzle-orm";
import { ownerLogins } from "@/db/accounts/owner-logins";
import type { AppDb, DbExecutor } from "@/db/client";
import { sendNotification } from "@/db/messages/notifications";
import { pushTripAlert } from "@/db/messages/push-subscriptions";
import { freshEachTurn } from "@/db/platform/query-helpers";
import { shops, tripScheduleDays, trips, tripsWithDeleted } from "@/db/schema/index";
import { notRehearsal } from "@/db/trips/trips";
import { listRollCallGaps, type OpenRollCall } from "@/features/boarding/roll-call-gaps";
import { issueShoreAlertStopToken } from "@/features/safety/shore-alert-tokens";
import {
  type NotificationProvider,
  notificationTripTitle,
  publicAppUrl,
  recipientLocale,
  staleRollCallPush,
} from "@/lib/messages/notifications";
import { log } from "@/lib/platform/log";
import { shopPath } from "@/lib/platform/staff-notices";
import { shoreAlertRecipient } from "@/lib/safety/shore-alert-contact";
import { nowDate } from "@/lib/time/clock";
import {
  isMissingReason,
  isStaleRollCallReason,
  STALE_ROLL_CALL_AFTER_MS,
  STALE_ROLL_CALL_LOOKBACK_MS,
} from "./rules";

/**
 * The stale-roll-call alert's hourly pass (rules: `./rules.ts`). Per departure due one, it asks
 * `listRollCallGaps`, claims the departure with a conditional update, then emails owners and pushes to
 * followers; on a course once per meeting day. A pass that reached nobody, or threw, releases the claim
 * in `finally`, so no boat is marked alerted with nothing sent. Counts and a link only, never who. Demo
 * shops and rehearsals never alert. The shore contact's send has its own claim, so a failed shore send
 * never undoes the owners'.
 */

export type StaleRollCallSummary = {
  checked: number;
  alerted: number;
  emails: number;
  shoreEmails: number;
  pushes: number;
  /** Owners' claims given back because no email or push landed. */
  released: number;
};

const CLAIMS = {
  owners: tripsWithDeleted.rollCallAlertedAt,
  shore: tripsWithDeleted.rollCallShoreAlertedAt,
} as const;
type Claim = keyof typeof CLAIMS;

/**
 * Take this meeting day's claim, or learn another pass has it. A claim from before this day began was
 * about an earlier day. Returns the replaced claim, null for none, false when held elsewhere.
 */
async function claimAlert(
  db: DbExecutor,
  claim: Claim,
  shopId: string,
  tripId: string,
  now: Date,
  dayEndsAt: Date,
): Promise<{ replaced: Date | null } | false> {
  const column = CLAIMS[claim];
  const [before] = await db
    .select({ at: column })
    .from(tripsWithDeleted)
    .where(
      and(
        eq(tripsWithDeleted.id, tripId),
        eq(tripsWithDeleted.shopId, shopId),
        isNull(tripsWithDeleted.deletedAt),
      ),
    );
  if (!before) return false;
  const replaced = before.at;
  // Conditional on the value just read: two passes cannot both take it.
  const where = and(
    eq(tripsWithDeleted.id, tripId),
    eq(tripsWithDeleted.shopId, shopId),
    replaced === null ? isNull(column) : and(eq(column, replaced), lt(column, dayEndsAt)),
  );
  const claimed =
    claim === "owners"
      ? await db
          .update(tripsWithDeleted)
          .set({ rollCallAlertedAt: now })
          .where(where)
          .returning({ id: tripsWithDeleted.id })
      : await db
          .update(tripsWithDeleted)
          .set({ rollCallShoreAlertedAt: now })
          .where(where)
          .returning({ id: tripsWithDeleted.id });
  return claimed.length > 0 ? { replaced } : false;
}

async function releaseAlert(
  db: DbExecutor,
  claim: Claim,
  shopId: string,
  tripId: string,
  claimedAt: Date,
  replaced: Date | null,
) {
  const column = CLAIMS[claim];
  const where = and(
    eq(tripsWithDeleted.id, tripId),
    eq(tripsWithDeleted.shopId, shopId),
    eq(column, claimedAt),
  );
  if (claim === "owners")
    await db.update(tripsWithDeleted).set({ rollCallAlertedAt: replaced }).where(where);
  else await db.update(tripsWithDeleted).set({ rollCallShoreAlertedAt: replaced }).where(where);
}

type AlertingGap = {
  title: string;
  endsAt: Date;
  diveNumber: number;
  notBackAboard: number;
  awaiting: number;
};

/**
 * A departure's open after-dive rows as one alert: a stated missing person's dive first, else the
 * earliest open count. The detector gives at most one diver and one crew row, different people, so the
 * sums never count anyone twice.
 */
function alertingGap(gaps: readonly OpenRollCall[]): AlertingGap | null {
  const afterDive = gaps.filter((gap) => isStaleRollCallReason(gap.reason) && !gap.stale);
  const lead = afterDive.find((gap) => isMissingReason(gap.reason)) ?? afterDive[0];
  if (!lead) return null;
  let notBackAboard = 0;
  let awaiting = 0;
  for (const gap of afterDive) {
    if (isMissingReason(gap.reason)) notBackAboard += gap.uncounted;
    awaiting += gap.awaiting;
  }
  return {
    title: lead.title,
    endsAt: lead.endsAt,
    diveNumber: lead.diveNumber,
    notBackAboard,
    awaiting,
  };
}

async function readAlertingShop(db: AppDb, shopId: string) {
  const rows = await db
    .select({
      id: shops.id,
      slug: shops.slug,
      name: shops.name,
      contactPhone: shops.contactPhone,
      defaultLocale: shops.defaultLocale,
      timezone: shops.timezone,
      shoreAlertEmail: shops.shoreAlertEmail,
      shoreAlertConsentAt: shops.shoreAlertConsentAt,
    })
    .from(shops)
    .where(eq(shops.id, shopId));
  const owners = await ownerLogins(db, shopId);
  return rows.map(({ shoreAlertEmail, shoreAlertConsentAt, ...shop }) => ({
    ...shop,
    owners,
    shore: shoreAlertRecipient({ email: shoreAlertEmail, consentAt: shoreAlertConsentAt }),
  }));
}

async function alertDeparture(
  db: AppDb,
  due: {
    shop: Awaited<ReturnType<typeof readAlertingShop>>[number];
    tripId: string;
    gap: AlertingGap;
  },
  send: { now: Date; origin: string; provider: NotificationProvider | undefined },
  pass: { summary: StaleRollCallSummary; failures: unknown[] },
): Promise<void> {
  const { shop, tripId, gap } = due;
  const { id: shopId, owners, shore } = shop;
  const { now, origin, provider } = send;
  const { summary, failures } = pass;
  const ownersClaim = await claimAlert(db, "owners", shopId, tripId, now, gap.endsAt);
  const shoreClaim =
    shore !== null && (await claimAlert(db, "shore", shopId, tripId, now, gap.endsAt));
  const checkpoint = `after_dive_${gap.diveNumber}`;
  const rollCallUrl = `${origin}${shopPath(shop.slug, "trips", tripId, "manifest")}?checkpoint=${checkpoint}`;
  // Clipped so a long title shortens the subject rather than failing every send.
  const tripTitle = notificationTripTitle(gap.title);
  const counts = { notBackAboard: gap.notBackAboard, awaiting: gap.awaiting };
  let ownersReached = 0;
  let shoreReached = false;
  const ownerCopies = new Set<string>();
  try {
    if (ownersClaim) {
      for (const owner of owners) {
        const delivery = await sendNotification(
          db,
          {
            kind: "roll_call_stale",
            shopId,
            personId: owner.personId,
            tripId,
            to: owner.email,
            locale: recipientLocale(owner.locale, shop.defaultLocale),
            recipientName: owner.fullName,
            shopName: shop.name,
            tripTitle,
            diveNumber: gap.diveNumber,
            ...counts,
            rollCallUrl,
            endsAt: gap.endsAt,
            timezone: shop.timezone,
            alertedAt: now,
          },
          provider,
        );
        if (delivery.status === "sent") {
          ownersReached += 1;
          summary.emails += 1;
          ownerCopies.add(owner.email);
        }
      }
    }
    if (shoreClaim) {
      if (ownerCopies.has(shore.toLowerCase())) {
        // An owner who is also the shore contact gets one copy.
        shoreReached = true;
      } else {
        const token = await issueShoreAlertStopToken(db, { shopId, email: shore });
        const delivery = await sendNotification(
          db,
          {
            kind: "roll_call_stale_shore",
            shopId,
            tripId,
            to: shore,
            locale: recipientLocale(null, shop.defaultLocale),
            shopName: shop.name,
            shopPhone: shop.contactPhone?.trim() || null,
            tripTitle,
            diveNumber: gap.diveNumber,
            ...counts,
            endsAt: gap.endsAt,
            timezone: shop.timezone,
            alertedAt: now,
            stopUrl: `${origin}/unsubscribe/${token}`,
          },
          provider,
        );
        if (delivery.status === "sent") {
          shoreReached = true;
          summary.emails += 1;
          summary.shoreEmails += 1;
        }
      }
    }
    if (ownersClaim) {
      const pushes = await pushTripAlert(db, shopId, tripId, {
        url: `${shopPath(shop.slug, "trips", tripId, "manifest")}?checkpoint=${checkpoint}`,
        words: (locale) =>
          staleRollCallPush(locale, { title: tripTitle, dive: gap.diveNumber, ...counts }),
      });
      ownersReached += pushes;
      summary.pushes += pushes;
    }
  } catch (error) {
    // The next departure still gets its pass; the throw is rethrown at the end.
    failures.push(error);
  } finally {
    if (ownersClaim && ownersReached === 0) {
      await releaseAlert(db, "owners", shopId, tripId, now, ownersClaim.replaced);
      summary.released += 1;
    }
    if (shoreClaim && !shoreReached) {
      await releaseAlert(db, "shore", shopId, tripId, now, shoreClaim.replaced);
    }
  }
  if (ownersReached > 0 || shoreReached) summary.alerted += 1;
}

export async function sendStaleRollCallAlerts(
  db: AppDb,
  input: { now?: Date; origin?: string | null; provider?: NotificationProvider } = {},
): Promise<StaleRollCallSummary> {
  const now = input.now ?? nowDate();
  const summary: StaleRollCallSummary = {
    checked: 0,
    alerted: 0,
    emails: 0,
    shoreEmails: 0,
    pushes: 0,
    released: 0,
  };
  const origin = input.origin === undefined ? publicAppUrl() : input.origin;
  if (!origin) return summary;
  const failures: unknown[] = [];
  const dueFrom = new Date(now.getTime() - STALE_ROLL_CALL_LOOKBACK_MS);
  const dueTo = new Date(now.getTime() - STALE_ROLL_CALL_AFTER_MS);
  // A course's earlier meeting day is due on its own.
  const dayDue = await db
    .selectDistinct({ tripId: tripScheduleDays.tripId })
    .from(tripScheduleDays)
    .where(and(lte(tripScheduleDays.endsAt, dueTo), gte(tripScheduleDays.endsAt, dueFrom)));
  const due = await db
    .select({ id: trips.id, shopId: trips.shopId })
    .from(trips)
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .where(
      and(
        notRehearsal(trips),
        eq(trips.status, "scheduled"),
        or(
          isNull(trips.rollCallAlertedAt),
          lt(trips.rollCallAlertedAt, dueTo),
          and(
            or(isNull(trips.rollCallShoreAlertedAt), lt(trips.rollCallShoreAlertedAt, dueTo)),
            isNotNull(shops.shoreAlertEmail),
          ),
        ),
        or(
          and(lte(trips.endsAt, dueTo), gte(trips.endsAt, dueFrom)),
          dayDue.length > 0
            ? inArray(
                trips.id,
                dayDue.map((row) => row.tripId),
              )
            : undefined,
        ),
        // A demo shop's divers are seeded and its owner's address is anybody's.
        eq(shops.isDemo, false),
      ),
    );
  summary.checked = due.length;
  const byShop = new Map<string, string[]>();
  for (const trip of due) byShop.set(trip.shopId, [...(byShop.get(trip.shopId) ?? []), trip.id]);

  for (const [shopId, tripIds] of byShop) {
    const gaps = await listRollCallGaps(db, shopId, now, tripIds);
    const open = new Map<string, AlertingGap>();
    for (const tripId of tripIds) {
      // Only due meeting days; of those the newest speaks, so an already-alerted earlier day cannot take this day's claim.
      const dueRows = gaps.filter(
        (row) =>
          row.tripId === tripId &&
          row.endsAt.getTime() <= dueTo.getTime() &&
          row.endsAt.getTime() >= dueFrom.getTime() &&
          isStaleRollCallReason(row.reason) &&
          !row.stale,
      );
      const newestDayRows = dueRows.filter((row) =>
        dueRows.every((other) => other.dayNumber <= row.dayNumber),
      );
      const gap = alertingGap(newestDayRows);
      if (gap) open.set(tripId, gap);
    }
    if (open.size === 0) continue;
    const alertingShops = await freshEachTurn(readAlertingShop(db, shopId));
    for (const shop of alertingShops)
      for (const [tripId, gap] of open) {
        await alertDeparture(
          db,
          { shop, tripId, gap },
          { now, origin, provider: input.provider },
          {
            summary,
            failures,
          },
        );
      }
  }
  // Ids and counts only.
  log("roll_call_alert.pass", "info", summary);
  const [firstFailure] = failures;
  if (failures.length !== 0) throw firstFailure;
  return summary;
}
