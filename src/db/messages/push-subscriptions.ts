import { and, desc, eq, exists, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  people,
  personRoles,
  pushSubscriptions,
  shops,
  tripAssignments,
  tripScheduleDays,
  trips,
  userAccounts,
} from "@/db/schema";
import { livePerson, liveTrip, notRehearsal } from "@/db/trips/trips-live";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { manifestChangedPush, type StaffPushWords } from "@/lib/messages/notifications";
import { recipientLocale } from "@/lib/messages/notifications/kind-fields";
import {
  sendWebPush,
  type WebPushTarget,
  webPushConfig,
} from "@/lib/messages/notifications/web-push";
import { nowDate } from "@/lib/time/clock";
import { pushIsLive } from "@/lib/trips/departure-clock";

/**
 * **Staff alerts on a phone** (ADR 20260804-manifest-web-push, amended by
 * 20261204-staff-alerts-follow-the-person). A staffer turns alerts on once per
 * device per shop; the device then follows every departure its person crews,
 * and an owner's device follows every departure. Who follows a departure is
 * read at send time from the roster, so a crew change moves the alerts with it.
 *
 * **Coalescing** lives here, in SQL: at most one manifest-changed push per
 * device per COALESCE_WINDOW_MS, claimed by the same UPDATE that selects, so
 * two concurrent roll-call writes cannot both push. The **departure window** is
 * checked against the live trip row (`pushIsLive`), never a stored copy.
 */

/** One push per device per minute, however many roll-call writes land inside it. */
export const COALESCE_WINDOW_MS = 60_000;
/**
 * Caps on how many devices one person, and one shop, may register: a bound on
 * the fan-out awaited inside a captain's roll-call tap. A person has a phone
 * and maybe a tablet; a shop's staff is not hundreds of devices.
 */
const MAX_DEVICES_PER_PERSON = 5;
const MAX_DEVICES_PER_SHOP = 200;
/** Ceiling on one fan-out, whatever the caps above let in. */
const MAX_PUSH_TARGETS_PER_EVENT = 50;
/** Sends run in chunks of this size rather than all at once. */
const PUSH_SEND_CONCURRENCY = 10;

export interface SavePushDeviceInput {
  shopId: string;
  personId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Turn alerts on for one device in one shop. Re-subscribing is normal (a
 * browser rotates keys) and updates in place; it never earns an extra push, so
 * `last_pushed_at` is left alone. `too_many` when the caps are reached.
 */
export async function recordPushDevice(
  db: AppDb,
  input: SavePushDeviceInput,
): Promise<{ ok: true } | { ok: false; reason: "too_many" }> {
  const [existing] = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.shopId, input.shopId),
        eq(pushSubscriptions.endpoint, input.endpoint),
      ),
    )
    .limit(1);
  if (!existing) {
    const [counts] = await db
      .select({
        forShop: sql<number>`count(*)::int`,
        forPerson: sql<number>`count(*) filter (where ${pushSubscriptions.personId} = ${input.personId})::int`,
      })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.shopId, input.shopId));
    if (
      (counts?.forShop ?? 0) >= MAX_DEVICES_PER_SHOP ||
      (counts?.forPerson ?? 0) >= MAX_DEVICES_PER_PERSON
    ) {
      return { ok: false, reason: "too_many" };
    }
  }
  const now = nowDate();
  await db
    .insert(pushSubscriptions)
    .values({ ...input, confirmedAt: now })
    .onConflictDoUpdate({
      target: [pushSubscriptions.shopId, pushSubscriptions.endpoint],
      set: {
        p256dh: input.p256dh,
        auth: input.auth,
        // A phone handed to another staffer follows its new person.
        personId: input.personId,
        confirmedAt: now,
      },
    });
  return { ok: true };
}

/**
 * Turn alerts off for one device in this shop. Returns whether the same
 * browser subscription still serves another shop, so the control drops it only
 * when nothing else needs it.
 */
export async function deletePushDevice(
  db: AppDb,
  shopId: string,
  endpoint: string,
): Promise<{ usedElsewhere: boolean }> {
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.shopId, shopId), eq(pushSubscriptions.endpoint, endpoint)));
  return { usedElsewhere: await isPushDeviceUsedElsewhere(db, shopId, endpoint) };
}

/**
 * Whether another shop still pushes to this browser subscription. Says only
 * yes or no about an endpoint the caller already holds.
 */
export async function isPushDeviceUsedElsewhere(
  db: AppDb,
  shopId: string,
  endpoint: string,
): Promise<boolean> {
  const [other] = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(and(ne(pushSubscriptions.shopId, shopId), eq(pushSubscriptions.endpoint, endpoint)))
    .limit(1);
  return Boolean(other);
}

/**
 * Whether this device has alerts on in this shop, read by the switch on every
 * page that shows it. A yes also counts as the device saying it is still in
 * use, which is what retention measures from.
 */
export async function confirmPushDevice(
  db: AppDb,
  shopId: string,
  endpoint: string,
): Promise<boolean> {
  const confirmed = await db
    .update(pushSubscriptions)
    .set({ confirmedAt: nowDate() })
    .where(and(eq(pushSubscriptions.shopId, shopId), eq(pushSubscriptions.endpoint, endpoint)))
    .returning({ id: pushSubscriptions.id });
  return confirmed.length > 0;
}

/**
 * The devices following a departure: a live departure that is not a
 * rehearsal, alerts on, the person live in this shop
 * with an active login and a staff role now, and either crewing this departure
 * or an owner. A subscription outlives a demotion or a disabled login, and a
 * push about who is unaccounted for is not news for someone who has left.
 */
function followersOf(db: AppDb, shopId: string, tripId: string) {
  const holdsRole = (roles: readonly string[]) =>
    exists(
      db
        .select({ one: sql`1` })
        .from(personRoles)
        .where(
          and(
            eq(personRoles.personId, pushSubscriptions.personId),
            inArray(personRoles.role, roles as (typeof STAFF_ROLES)[number][]),
          ),
        ),
    );
  return and(
    eq(pushSubscriptions.shopId, shopId),
    // A rehearsal pushes nothing to anyone (ADR 20261012-rehearsal-departures).
    exists(
      db
        .select({ one: sql`1` })
        .from(trips)
        .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId), liveTrip(), notRehearsal())),
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(people)
        .where(
          and(eq(people.id, pushSubscriptions.personId), eq(people.shopId, shopId), livePerson()),
        ),
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(userAccounts)
        .where(
          and(
            eq(userAccounts.personId, pushSubscriptions.personId),
            eq(userAccounts.status, "active"),
          ),
        ),
    ),
    holdsRole(STAFF_ROLES),
    or(
      holdsRole(["owner"]),
      exists(
        db
          .select({ one: sql`1` })
          .from(tripAssignments)
          .where(
            and(
              eq(tripAssignments.tripId, tripId),
              eq(tripAssignments.personId, pushSubscriptions.personId),
            ),
          ),
      ),
    ),
  );
}

/**
 * Claim the followers due a manifest-changed push, marking them pushed in the
 * same statement, so two concurrent roll-call writes cannot both send.
 */
export async function claimDuePushTargets(
  db: AppDb,
  shopId: string,
  tripId: string,
  now: Date = nowDate(),
): Promise<(WebPushTarget & { id: string; personId: string })[]> {
  const coalesceCutoff = new Date(now.getTime() - COALESCE_WINDOW_MS);
  const followers = await db
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(followersOf(db, shopId, tripId))
    .limit(MAX_PUSH_TARGETS_PER_EVENT);
  if (followers.length === 0) return [];
  // The window is asked again by the UPDATE itself, which Postgres re-checks
  // against a row a concurrent claim just wrote: only one of them sends.
  return db
    .update(pushSubscriptions)
    .set({ lastPushedAt: now })
    .where(
      and(
        eq(pushSubscriptions.shopId, shopId),
        inArray(
          pushSubscriptions.id,
          followers.map((row) => row.id),
        ),
        or(
          isNull(pushSubscriptions.lastPushedAt),
          lt(pushSubscriptions.lastPushedAt, coalesceCutoff),
        ),
      ),
    )
    .returning({
      id: pushSubscriptions.id,
      personId: pushSubscriptions.personId,
      endpoint: pushSubscriptions.endpoint,
      p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth,
    });
}

/**
 * Delete by primary key — used when the push service reports an endpoint gone.
 *
 * Takes `shopId` and names it in the `where` even though today's only caller
 * passes ids it just claimed under that same shop. An exported function that
 * deletes by bare id is a cross-tenant delete primitive waiting for its second
 * caller; the predicate costs nothing and means this cannot become one.
 */
export async function deletePushSubscriptionsById(
  db: AppDb,
  shopId: string,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.shopId, shopId), inArray(pushSubscriptions.id, ids)));
}

type PushDeliveryTarget = WebPushTarget & { id: string; personId: string };

/** Shared bounded delivery mechanics; target selection and payload policy stay with callers. */
async function sendPushTargets(
  db: AppDb,
  shopId: string,
  targets: PushDeliveryTarget[],
  localeByPerson: Map<string, string | null>,
  defaultLocale: string,
  config: NonNullable<ReturnType<typeof webPushConfig>>,
  payloadFor: (target: PushDeliveryTarget, locale: string) => Parameters<typeof sendWebPush>[1],
): Promise<number> {
  let sent = 0;
  const gone: string[] = [];
  for (let index = 0; index < targets.length; index += PUSH_SEND_CONCURRENCY) {
    const chunk = targets.slice(index, index + PUSH_SEND_CONCURRENCY);
    const results = await Promise.all(
      chunk.map(async (target) => {
        const locale = recipientLocale(localeByPerson.get(target.personId), defaultLocale);
        return {
          id: target.id,
          result: await sendWebPush(target, payloadFor(target, locale), config),
        };
      }),
    );
    for (const entry of results) {
      if (entry.result.status === "sent") sent += 1;
      if (entry.result.status === "gone") gone.push(entry.id);
    }
  }
  await deletePushSubscriptionsById(db, shopId, gone);
  return sent;
}

/**
 * Fan out one "this trip's roll call changed" push.
 *
 * Best-effort throughout, and never throws: this runs off the back of a
 * roll-call write, and a push service being slow or down must never fail the
 * write that a captain is standing on the dock waiting for. Endpoints the push
 * service reports as gone are deleted on sight, which is the only pruning the
 * common case needs.
 */
export async function pushManifestChanged(
  db: AppDb,
  shopId: string,
  tripId: string,
  now: Date = nowDate(),
): Promise<void> {
  try {
    const config = webPushConfig();
    if (!config) return;

    // The departure window, read from the trip as it stands right now rather
    // than from a copy taken when someone subscribed. `endsAt` is the later of
    // the trip's own end and its last scheduled day, so a multi-day course is
    // covered for its whole run instead of only day one.
    const [trip] = await db
      .select({ startsAt: trips.startsAt, endsAt: trips.endsAt })
      .from(trips)
      // A rehearsal pushes nothing to anyone (ADR 20261012-rehearsal-departures).
      .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId), liveTrip(), notRehearsal()))
      .limit(1);
    if (!trip) return;
    // Read as typed columns and compared in JS rather than as one `greatest(…)`
    // expression: a raw SQL cast comes back unparsed, and a string here would
    // throw inside the best-effort catch below — which is to say it would
    // disable push silently rather than loudly.
    const [lastDay] = await db
      .select({ endsAt: tripScheduleDays.endsAt })
      .from(tripScheduleDays)
      .where(eq(tripScheduleDays.tripId, tripId))
      .orderBy(desc(tripScheduleDays.endsAt))
      .limit(1);
    const endsAt =
      lastDay && lastDay.endsAt.getTime() > trip.endsAt.getTime() ? lastDay.endsAt : trip.endsAt;
    if (!pushIsLive({ startsAt: trip.startsAt, endsAt }, now)) return;

    const targets = await claimDuePushTargets(db, shopId, tripId, now);
    if (targets.length === 0) return;

    // Words are resolved here, not in the service worker: that file is static,
    // cannot reach a message bundle, and no user-facing string may live outside
    // src/i18n. Each device gets its own reader's locale, per ADR
    // 20260731-per-person-notification-locale — the same
    // person-then-shop-default fallback every other notification uses.
    const [shop] = await db
      .select({ slug: shops.slug, defaultLocale: shops.defaultLocale })
      .from(shops)
      .where(eq(shops.id, shopId))
      .limit(1);
    if (!shop) return;
    const localeRows = await db
      .select({ id: people.id, locale: people.locale })
      .from(people)
      // diveday:allow-deleted-people: locales for recipients the fan-out already chose.
      // Shop-scoped like every other query here, though the ids come from rows
      // already claimed under this shop: this is the one read in the fan-out
      // whose `where` would otherwise not name the tenant.
      .where(
        and(
          eq(people.shopId, shopId),
          inArray(
            people.id,
            targets.map((target) => target.personId),
          ),
        ),
      );
    const localeByPerson = new Map(localeRows.map((row) => [row.id, row.locale]));
    const url = `/shop/${shop.slug}/trips/${tripId}/manifest`;

    // Chunked rather than one big `Promise.all`: every in-flight send is an
    // open socket, and this runs inside a roll-call write. A bounded number of
    // concurrent requests keeps the worst case proportional to the chunk size
    // rather than to the number of subscribers.
    await sendPushTargets(
      db,
      shopId,
      targets,
      localeByPerson,
      shop.defaultLocale,
      config,
      (_target, locale) => ({
        kind: "manifest-changed",
        tripId,
        url,
        ...manifestChangedPush(locale),
      }),
    );
  } catch {
    // Best-effort by design — see the docblock.
  }
}

/**
 * **One push about one departure to every device following its manifest,
 * now** — the stale-roll-call alert (batch 6, item 6;
 * src/features/boarding/roll-call-alerts/store.ts). Unlike {@link pushManifestChanged} it neither
 * coalesces nor asks the departure window: it is sent once per departure, by
 * a pass that has already claimed it. Same ceilings, same allowlist (inside
 * `sendWebPush`), same pruning of endpoints the push service says are gone,
 * and the same "never throws": a push service being down must not stop the
 * owner's email beside it. Words are resolved per device in its owner's
 * locale, never in the service worker. Returns how many sends went.
 *
 * Only to the departure's followers (`followersOf`): its crew and the owners,
 * while they are still staff here.
 */
export async function pushTripAlert(
  db: AppDb,
  shopId: string,
  tripId: string,
  message: {
    url: string;
    /** The push's words in one device owner's locale (`src/lib/messages/notifications/staff-push.ts`). */
    words: (locale: string) => StaffPushWords;
  },
): Promise<number> {
  try {
    const config = webPushConfig();
    if (!config) return 0;
    const targets = await db
      .select({
        id: pushSubscriptions.id,
        personId: pushSubscriptions.personId,
        endpoint: pushSubscriptions.endpoint,
        p256dh: pushSubscriptions.p256dh,
        auth: pushSubscriptions.auth,
      })
      .from(pushSubscriptions)
      .where(followersOf(db, shopId, tripId))
      .limit(MAX_PUSH_TARGETS_PER_EVENT);
    if (targets.length === 0) return 0;
    const [shop] = await db
      .select({ defaultLocale: shops.defaultLocale })
      .from(shops)
      .where(eq(shops.id, shopId))
      .limit(1);
    if (!shop) return 0;
    const localeRows = await db
      .select({ id: people.id, locale: people.locale })
      .from(people)
      // diveday:allow-deleted-people: locales for recipients the subscriptions already name.
      .where(
        and(
          eq(people.shopId, shopId),
          inArray(
            people.id,
            targets.map((target) => target.personId),
          ),
        ),
      );
    const localeByPerson = new Map(localeRows.map((row) => [row.id, row.locale]));
    // The manifest's own payload shape, so the service worker shows it with
    // no change: it refreshes the saved copy and shows these words when no page
    // of the app is visible.
    return await sendPushTargets(
      db,
      shopId,
      targets,
      localeByPerson,
      shop.defaultLocale,
      config,
      (_target, locale) => ({
        kind: "manifest-changed",
        tripId,
        url: message.url,
        ...message.words(locale),
      }),
    );
  } catch {
    // Best-effort by design — see the docblock.
    return 0;
  }
}
