import { and, eq, exists, gte, inArray, isNull, sql } from "drizzle-orm";
import { ownerLogins } from "@/db/accounts/owner-logins";
import type { AppDb, DbExecutor } from "@/db/client";
import { sendNotification, sendUnderClaim } from "@/db/messages/notifications";
import {
  includingRemoved,
  peopleWithRemoved,
  rollCallEventsBothSubjects,
  shops,
  trips,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema";
import { notRehearsal } from "@/db/trips/trips";
import {
  type NotificationProvider,
  notificationTripTitle,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications/index";
import { log } from "@/lib/platform/log";
import { shopPath } from "@/lib/platform/staff-notices";
import { asError } from "@/lib/platform/unknown-value";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { rungOffsetMs } from "@/lib/trips/departure-clock";

/**
 * The owner's How it went email (glossary): once per departure, at the first shop tick once the recap
 * is due. Only a departure somebody counted; never a demo, rehearsal or cancelled one. Claimed by a
 * conditional update and given back by a pass that reached nobody or threw. Past the lookback, never sent.
 */
const HOW_IT_WENT_LOOKBACK_MS = 48 * HOUR_MS;

/** Their own answer, else on. Only an owner may open the page, so only an owner is asked. */
function howItWentEmailWanted(choice: boolean | null): boolean {
  return choice ?? true;
}

export type HowItWentEmailSummary = {
  checked: number;
  sent: number;
  emails: number;
  released: number;
};

async function claim(db: DbExecutor, tripId: string, now: Date): Promise<boolean> {
  const claimed = await db
    .update(tripsWithDeleted)
    .set({ howItWentSentAt: now })
    .where(and(eq(tripsWithDeleted.id, tripId), isNull(tripsWithDeleted.howItWentSentAt)))
    .returning({ id: tripsWithDeleted.id });
  return claimed.length > 0;
}

async function release(db: DbExecutor, tripId: string, claimedAt: Date) {
  await db
    .update(tripsWithDeleted)
    .set({ howItWentSentAt: null })
    .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.howItWentSentAt, claimedAt)));
}

async function wantingOwners(db: DbExecutor, shopId: string) {
  const owners = await ownerLogins(db, shopId);
  if (owners.length === 0) return owners;
  const choices = await db
    .select({ personId: userAccounts.personId, choice: userAccounts.howItWentEmail })
    .from(userAccounts)
    .where(
      inArray(
        userAccounts.personId,
        owners.map((owner) => owner.personId),
      ),
    );
  const off = new Set(
    choices.filter((row) => !howItWentEmailWanted(row.choice)).map((row) => row.personId),
  );
  return owners.filter((owner) => !off.has(owner.personId));
}

export async function sendDueHowItWentEmails(
  db: AppDb,
  input: { now?: Date; origin?: string; provider?: NotificationProvider } = {},
): Promise<HowItWentEmailSummary> {
  const now = input.now ?? nowDate();
  const summary: HowItWentEmailSummary = { checked: 0, sent: 0, emails: 0, released: 0 };
  const { origin = publicAppUrl() } = input;
  const dueTo = new Date(now.getTime() - rungOffsetMs("recap_due"));
  const dueFrom = new Date(dueTo.getTime() - HOW_IT_WENT_LOOKBACK_MS);
  const due = await db
    .select({
      id: trips.id,
      shopId: trips.shopId,
      title: trips.title,
      startsAt: trips.startsAt,
      slug: shops.slug,
      shopName: shops.name,
      defaultLocale: shops.defaultLocale,
      timezone: shops.timezone,
    })
    .from(trips)
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .where(
      and(
        notRehearsal(trips),
        eq(trips.status, "scheduled"),
        isNull(trips.howItWentSentAt),
        // Strictly past the rung, as `recapIsDue` reads it.
        sql`${trips.endsAt} < ${dueTo}`,
        gte(trips.endsAt, dueFrom),
        eq(shops.isDemo, false),
        exists(
          db
            .select({ one: sql`1` })
            .from(rollCallEventsBothSubjects)
            .where(
              and(
                eq(rollCallEventsBothSubjects.tripId, trips.id),
                eq(rollCallEventsBothSubjects.shopId, trips.shopId),
              ),
            ),
        ),
      ),
    );
  summary.checked = due.length;
  let failure: Error | undefined;
  const ownersByShop = new Map<string, Awaited<ReturnType<typeof wantingOwners>>>();
  for (const trip of due) {
    let owners = ownersByShop.get(trip.shopId);
    if (!owners) {
      owners = await wantingOwners(db, trip.shopId);
      ownersByShop.set(trip.shopId, owners);
    }
    if (owners.length === 0) continue;
    if (!(await claim(db, trip.id, now))) continue;
    let reached = 0;
    const giveBack = async () => {
      await release(db, trip.id, now);
      summary.released += 1;
    };
    try {
      await sendUnderClaim(giveBack, async (noteDelivery) => {
        for (const owner of owners) {
          const delivery = await sendNotification(
            db,
            {
              kind: "how_it_went",
              shopId: trip.shopId,
              personId: owner.personId,
              tripId: trip.id,
              to: owner.email,
              locale: recipientLocale(owner.locale, trip.defaultLocale),
              recipientName: owner.fullName,
              shopName: trip.shopName,
              tripTitle: notificationTripTitle(trip.title),
              startsAt: trip.startsAt,
              timezone: trip.timezone,
              pageUrl: `${origin}${shopPath(trip.slug, "trips", trip.id, "how-it-went")}`,
              settingsUrl: `${origin}${shopPath(trip.slug, "me", "email")}`,
              sentAt: now,
            },
            input.provider,
          );
          noteDelivery(delivery);
          if (delivery.status === "sent") {
            reached += 1;
            summary.emails += 1;
          }
        }
      });
    } catch (error) {
      failure ??= asError(error);
    }
    if (reached > 0) summary.sent += 1;
  }
  // Ids and counts only.
  log("how_it_went_email.pass", "info", summary);
  if (failure) throw failure;
  return summary;
}

export async function readHowItWentEmailChoice(
  db: DbExecutor,
  input: { shopId: string; personId: string },
): Promise<{ wanted: boolean; isDefault: boolean } | null> {
  const owner = (await ownerLogins(db, input.shopId)).find(
    (login) => login.personId === input.personId,
  );
  if (!owner) return null;
  const [row] = await db
    .select({ choice: userAccounts.howItWentEmail })
    .from(userAccounts)
    .where(eq(userAccounts.personId, input.personId))
    .limit(1);
  const choice = row?.choice ?? null;
  return { wanted: howItWentEmailWanted(choice), isDefault: choice === null };
}

/** Only ever the session's own row. */
export async function setHowItWentEmailChoice(
  db: DbExecutor,
  input: { shopId: string; personId: string; wanted: boolean },
): Promise<boolean> {
  const updated = await db
    .update(userAccounts)
    .set({ howItWentEmail: input.wanted })
    .where(
      and(
        eq(userAccounts.personId, input.personId),
        sql`exists (select 1 from ${includingRemoved(peopleWithRemoved)} where ${peopleWithRemoved.id} = ${userAccounts.personId} and ${peopleWithRemoved.shopId} = ${input.shopId})`,
      ),
    )
    .returning({ id: userAccounts.id });
  return updated.length > 0;
}
