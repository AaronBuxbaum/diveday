import { and, asc, eq, gte, isNotNull, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Client } from "pg";
import type { AppDb } from "@/db/client";
import { pushManifestChanged } from "@/db/messages/push-subscriptions";
import { withExplicitSslMode } from "@/db/platform/connection-string";
import { unshownOrder } from "@/db/platform/query-helpers";
import { bookings, trips } from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { readEnv } from "@/lib/platform/env";
import { log } from "@/lib/platform/log";
import { fieldOf } from "@/lib/platform/unknown-value";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";

type ManifestEvent = { shopId: string; tripId: string };
type Listener = ManifestEvent & { onEvent: () => void };

const NOTIFY_CHANNEL = "manifest_events";
const RECONNECT_BASE_MS = 2000;
const RECONNECT_MAX_MS = 30_000;

/**
 * Idle time before the shared LISTEN connection closes (ADR 20260806-manifest-listen-connection-ceiling): a Neon
 * direct connection is scarce. Two minutes is ~60x a viewer's own ~4-minute reconnect gap, so only an instance that
 * stopped serving manifest streams closes.
 */
export const LISTEN_IDLE_CLOSE_MS = 120_000;

/**
 * Per-instance subscriber ceiling: a safety valve, not a routine bound (500 is ~160 shops' manifests on one instance).
 * Enforced by the route, which degrades to polling; count and subscribe run with no await between them.
 */
export const MAX_MANIFEST_SUBSCRIBERS = 500;

/** `generation` makes closing safe: a reconnect timer from a closed connection is older and must not revive it. */
type ListenState = {
  generation: number;
  running: boolean;
  client: NotifyClient | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
};

// Survive Next.js dev-server HMR the same way src/db/client.ts's db promise
// does: module state resets on reload, globalThis doesn't.
declare global {
  var divedayManifestListeners: Set<Listener> | undefined;
  var divedayManifestListen: ListenState | undefined;
}
const globalForManifestEvents = globalThis;

function listeners(): Set<Listener> {
  globalForManifestEvents.divedayManifestListeners ??= new Set();
  return globalForManifestEvents.divedayManifestListeners;
}

function listenState(): ListenState {
  globalForManifestEvents.divedayManifestListen ??= {
    generation: 0,
    running: false,
    client: null,
    reconnectTimer: null,
    idleTimer: null,
  };
  return globalForManifestEvents.divedayManifestListen;
}

/** SSE viewers this instance fans out to; the route's ceiling input and the operator's direct-connection correlate. */
export function manifestSubscriberCount(): number {
  return listeners().size;
}

function dispatch(event: ManifestEvent): void {
  for (const listener of listeners()) {
    if (listener.shopId === event.shopId && listener.tripId === event.tripId) listener.onEvent();
  }
}

/**
 * One LISTEN connection per warm instance with a live viewer, never per viewer (ADR 20260726-manifest-push-refresh).
 * LISTEN needs a session, which Neon's pooled (PgBouncer transaction-mode) URL cannot hold, so it dials the direct
 * URL. Reconnects with backoff; while down, the caller's own poll covers the gap.
 */
function ensureListening(): void {
  const state = listenState();
  if (state.running) return;
  void connectAndListen(RECONNECT_BASE_MS);
}

/** Bumping the generation first stops an in-flight `connectAndListen` or pending reconnect reviving the connection. */
function stopListening(reason: "idle"): void {
  const state = listenState();
  state.generation += 1;
  state.running = false;
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  const client = state.client;
  state.client = null;
  if (client) {
    client.removeAllListeners();
    void Promise.resolve(client.end()).catch(() => undefined);
  }
  log("manifest_events.listen_closed", "info", { reason });
}

function cancelIdleClose(): void {
  const state = listenState();
  if (!state.idleTimer) return;
  clearTimeout(state.idleTimer);
  state.idleTimer = null;
}

/** A no-op in PGlite mode, where nothing was dialed. */
function scheduleIdleClose(): void {
  const state = listenState();
  if (!state.running || state.idleTimer || listeners().size > 0) return;
  state.idleTimer = setTimeout(() => {
    state.idleTimer = null;
    // Re-checked, not assumed: a subscriber that arrived and left again inside
    // the window cancels and re-arms this, but one that arrived and *stayed*
    // must keep the connection.
    if (listeners().size === 0) stopListening("idle");
  }, LISTEN_IDLE_CLOSE_MS);
}

/** The `pg.Client` methods this module calls, narrowed so tests can drive it with a fake client. */
export type NotifyClient = Pick<Client, "connect" | "query" | "end" | "on" | "removeAllListeners">;

/** Tests pass a fake `createClient`; production always dials the direct, not pooled, connection. */
export async function connectAndListen(
  retryDelayMs: number,
  createClient?: () => NotifyClient,
): Promise<void> {
  const connectionString = readEnv("DATABASE_URL_UNPOOLED") || readEnv("DATABASE_URL");
  const dial =
    // mutation-ok: a function is never falsy, so ?? and || pick the same dialer
    createClient ??
    (connectionString
      ? () => new Client({ connectionString: withExplicitSslMode(connectionString) })
      : undefined);
  if (!dial) return;
  const state = listenState();
  // Claimed synchronously, before the first await, so a second caller landing
  // in the same tick sees `running` and does not dial a second connection.
  state.running = true;
  const generation = state.generation;
  const client: NotifyClient = dial();
  let reconnecting = false;
  // Reset once LISTEN succeeds, so a later drop retries fast instead of inheriting this attempt's backoff.
  let nextDelayMs = retryDelayMs;
  const reconnect = () => {
    if (reconnecting) return;
    reconnecting = true;
    client.removeAllListeners();
    void client.end().catch(() => undefined);
    // Closed while up: stay down rather than re-open a direct connection nobody listens on.
    if (state.generation !== generation) return;
    if (state.client === client) state.client = null;
    const delay = nextDelayMs;
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      if (state.generation !== generation) return;
      void connectAndListen(Math.min(delay * 2, RECONNECT_MAX_MS), createClient);
    }, delay);
  };
  client.on("error", reconnect);
  client.on("end", reconnect);
  client.on("notification", (message) => {
    if (message.channel !== NOTIFY_CHANNEL || !message.payload) return;
    try {
      const parsed = JSON.parse(message.payload);
      if (typeof parsed?.shopId === "string" && typeof parsed?.tripId === "string") {
        dispatch({ shopId: parsed.shopId, tripId: parsed.tripId });
      }
    } catch {
      // A malformed payload (a future/rolled-back version of this code
      // publishing a different shape) is dropped rather than crashing the
      // one listener every trip's stream shares.
    }
  });
  try {
    await client.connect();
    await client.query(`LISTEN ${NOTIFY_CHANNEL}`);
    if (state.generation !== generation) {
      // Closed while this was still dialing — end it rather than leave a live
      // direct connection with no owner.
      client.removeAllListeners();
      void Promise.resolve(client.end()).catch(() => undefined);
      return;
    }
    state.client = client;
    nextDelayMs = RECONNECT_BASE_MS;
    // The operator's only handle on how many Neon connection slots this feature holds.
    log("manifest_events.listen_opened", "info", { subscribers: listeners().size });
  } catch (error) {
    // Postgres refuses at its ceiling with SQLSTATE 53300/53400; log the code, never the message (it can carry connection detail).
    log("manifest_events.listen_connect_failed", "warn", {
      sqlstate: sqlState(error),
      retryInMs: nextDelayMs,
    });
    reconnect();
  }
}

/** A `pg` error's SQLSTATE, when the failure came from Postgres at all. */
function sqlState(error: unknown): string | undefined {
  const code = fieldOf(error, "code");
  return typeof code === "string" ? code : undefined;
}

/**
 * Subscribe to "trip X's roll call changed": Postgres LISTEN/NOTIFY when DATABASE_URL is set, in-process on PGlite.
 * A viewer holds the direct connection (ADR 20260806-manifest-listen-connection-ceiling), so callers must call the
 * returned unsubscribe.
 */
export function subscribeManifestEvents(
  shopId: string,
  tripId: string,
  onEvent: () => void,
): () => void {
  // Before anything else: a subscriber arriving inside the idle window keeps
  // the connection that is already open, rather than being handed one that is
  // about to close underneath it.
  cancelIdleClose();
  ensureListening();
  const listener: Listener = { shopId, tripId, onEvent };
  listeners().add(listener);
  return () => {
    if (!listeners().delete(listener)) return;
    scheduleIdleClose();
  };
}

/**
 * Raise "trip X's roll call changed". Awaited, since a serverless runtime can freeze an unawaited promise; never
 * throws, because the roll-call write already committed and subscribers fall back to their poll.
 */
export async function publishManifestEvent(
  db: AppDb,
  shopId: string,
  tripId: string,
): Promise<void> {
  await publishOne(db, shopId, tripId);
  // A charter seat marked as a training dive is asked the forms
  // of a seat on this departure, and boards on whether that seat still holds:
  // whatever changed here can change what the charter's manifest says.
  for (const charterId of await chartersMarkedOn(db, shopId, tripId)) {
    await publishOne(db, shopId, charterId);
  }
}

/** The most charters one departure's change signals; a real course has a handful. */
const MAX_MARKED_CHARTERS_PER_CHANGE = 25;

/** Departures whose seats' training mark names a seat on this one; never throws. */
async function chartersMarkedOn(db: AppDb, shopId: string, tripId: string): Promise<string[]> {
  const enrollment = alias(bookings, "enrollment");
  try {
    const rows = await db
      .selectDistinct({ id: bookings.tripId })
      .from(bookings)
      .innerJoin(enrollment, eq(enrollment.id, bookings.trainingEnrollmentBookingId))
      .where(
        and(
          // Stated so the planner starts from `bookings_training_enrollment_idx` rather than the shop; stale statistics otherwise nest the shop's bookings against itself.
          isNotNull(bookings.trainingEnrollmentBookingId),
          eq(bookings.shopId, shopId),
          eq(enrollment.shopId, shopId),
          eq(enrollment.tripId, tripId),
          ne(bookings.tripId, tripId),
        ),
      )
      .orderBy(asc(bookings.tripId))
      .limit(MAX_MARKED_CHARTERS_PER_CHANGE);
    return rows.map((row) => row.id);
  } catch {
    return [];
  }
}

/** {@link publishManifestEvent} for one departure alone. */
async function publishOne(db: AppDb, shopId: string, tripId: string): Promise<void> {
  try {
    if (!readEnv("DATABASE_URL")) {
      dispatch({ shopId, tripId });
      return;
    }
    // A single statement, not a session-scoped command — safe over the
    // pooled (PgBouncer transaction-mode) connection, unlike LISTEN above.
    await db.execute(
      sql`select pg_notify(${NOTIFY_CHANNEL}, ${JSON.stringify({ shopId, tripId })})`,
    );
  } catch {
    // Best-effort by design — see docblock above.
  }
  // Web Push reaches frozen pages the NOTIFY cannot (ADR 20260804-manifest-web-push); awaited, since a serverless invocation can freeze; it swallows its own failures and coalesces bursts.
  await pushManifestChanged(db, shopId, tripId);
}

/** Fan-out ceiling for one person-level change, inside the push transport's budget (ADR 20260804-manifest-push-transport). */
const MAX_DEPARTURES_PER_PERSON_CHANGE = 25;

/**
 * Raise "roll call changed" for every live, unsailed departure this person holds a seat on, after a change about
 * them (card review, sighting, nitrox review, waiver), so a manifest's stale clearance cannot outlive the next
 * refresh. Never throws; call after the write commits.
 */
export async function publishManifestEventsForPerson(
  db: AppDb,
  shopId: string,
  personId: string,
  now: Date = nowDate(),
): Promise<void> {
  let departures: string[];
  try {
    const rows = await db
      .selectDistinct({ id: trips.id, startsAt: trips.startsAt })
      .from(bookings)
      .innerJoin(trips, eq(trips.id, bookings.tripId))
      .where(
        and(
          eq(bookings.shopId, shopId),
          eq(bookings.personId, personId),
          seatNotCancelled,
          eq(trips.shopId, shopId),
          eq(trips.status, "scheduled"),
          // A day of slack under "now": the exact sailed test is `hasSailed`,
          // applied below, so the buffer has one spelling.
          gte(trips.startsAt, new Date(now.getTime() - DAY_MS)),
        ),
      )
      .orderBy(...unshownOrder(asc(trips.startsAt), asc(trips.id)))
      .limit(MAX_DEPARTURES_PER_PERSON_CHANGE);
    departures = rows.filter((row) => !hasSailed(row.startsAt, now)).map((row) => row.id);
  } catch {
    return;
  }
  for (const tripId of departures) await publishManifestEvent(db, shopId, tripId);
}

export function keepStreamAlive({
  beat,
  beatEveryMs,
  retire,
  retireAfterMs,
}: {
  beat: () => void;
  beatEveryMs: number;
  retire: () => void;
  retireAfterMs: number;
}): () => void {
  const heartbeat = setInterval(beat, beatEveryMs);
  const retirement = setTimeout(retire, retireAfterMs);
  return () => {
    clearInterval(heartbeat);
    clearTimeout(retirement);
  };
}
