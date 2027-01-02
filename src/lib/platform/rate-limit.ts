import { createHash } from "node:crypto";
import { readEnv } from "@/lib/platform/env";
import { nowMs } from "@/lib/time/clock";
import { log } from "./log";

/**
 * The per-source abuse-control seam for public write boundaries: a token bucket, so a burst up
 * to `capacity` passes and the rate refills continuously. A store never becomes an outage for
 * legitimate traffic (fail-open, below); the Postgres store is ADR 20261118-rate-limits-in-postgres.
 */

export type RateLimitConfig = {
  capacity: number;
  refillPerMs: number;
};

export type RateLimitResult = { allowed: boolean; retryAfterMs: number };

export interface RateLimitStore {
  take(
    key: string,
    config: RateLimitConfig,
    now: number,
  ): RateLimitResult | Promise<RateLimitResult>;
  /** Gives back one token `take` spent, capped at capacity; an unseen key stays unseen. */
  refund(key: string, config: RateLimitConfig, now: number): void | Promise<void>;
}

type Bucket = { tokens: number; updatedAt: number };

/** Bounds the in-memory store against unlimited distinct keys; overflow evicts the oldest bucket. */
const MAX_BUCKETS = 50_000;

/**
 * In-process token bucket, per server instance only (ADR 20260724-rate-limiting); a deployment
 * uses `postgresRateLimitStore`.
 */
export function inMemoryRateLimitStore(): RateLimitStore {
  const buckets = new Map<string, Bucket>();
  return {
    take(key, config, now) {
      const existing = buckets.get(key);
      const elapsed = existing ? Math.max(0, now - existing.updatedAt) : 0;
      const tokens = existing
        ? Math.min(config.capacity, existing.tokens + elapsed * config.refillPerMs)
        : config.capacity;

      if (tokens < 1) {
        buckets.set(key, { tokens, updatedAt: now });
        const deficit = 1 - tokens;
        const retryAfterMs =
          config.refillPerMs > 0
            ? Math.ceil(deficit / config.refillPerMs)
            : Number.POSITIVE_INFINITY;
        return { allowed: false, retryAfterMs };
      }

      if (!existing && buckets.size >= MAX_BUCKETS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
      buckets.set(key, { tokens: tokens - 1, updatedAt: now });
      return { allowed: true, retryAfterMs: 0 };
    },
    refund(key, config, now) {
      const existing = buckets.get(key);
      if (!existing) return;
      const elapsed = Math.max(0, now - existing.updatedAt);
      const tokens = Math.min(config.capacity, existing.tokens + elapsed * config.refillPerMs);
      buckets.set(key, { tokens: Math.min(config.capacity, tokens + 1), updatedAt: now });
    },
  };
}

/** In-process until `src/instrumentation.ts` installs the Postgres store (`src/lib` takes no value from `src/db`). */
let defaultStore: RateLimitStore = inMemoryRateLimitStore();
let defaultStoreKind: "postgres" | "memory" = "memory";

export function setDefaultRateLimitStore(store: RateLimitStore, kind: "postgres"): void {
  defaultStore = store;
  defaultStoreKind = kind;
}

/**
 * Minimum gap between two store-failure reports: a broken store fails every request at once, so
 * an undamped report floods Sentry; `swallowed` keeps the rate.
 */
const STORE_ERROR_REPORT_INTERVAL_MS = 60_000;

const storeErrors = { lastReportedAt: Number.NEGATIVE_INFINITY, swallowed: 0 };

/**
 * Reports a store failure without the key: nothing types it as a hash, and a raw email or token
 * must never reach a log. Sentry loads lazily, and the body cannot throw.
 */
async function reportStoreFailure(error: unknown, store: RateLimitStore, now: number) {
  try {
    storeErrors.swallowed += 1;
    const sinceLastReport = now - storeErrors.lastReportedAt;
    if (sinceLastReport >= 0 && sinceLastReport < STORE_ERROR_REPORT_INTERVAL_MS) return;
    const swallowed = storeErrors.swallowed;
    storeErrors.swallowed = 0;
    storeErrors.lastReportedAt = now;

    const kind = store === defaultStore ? defaultStoreKind : "injected";
    log("rate_limit.store_failed", "error", {
      store: kind,
      error: error instanceof Error ? error.name : typeof error,
      swallowed,
    });
    const Sentry = await import("@sentry/nextjs");
    Sentry.captureException(error, {
      tags: { rate_limit_store: kind },
      extra: { swallowed_since_last_report: swallowed },
    });
  } catch {
    // Nothing to do about a broken reporter but keep the request moving.
  }
}

/**
 * Lets the e2e fleet's one shared in-memory store stop throttling, like DIVEDAY_CLOCK: only by an
 * explicit env var, and never when a real database is configured.
 */
function rateLimitDisabled(): boolean {
  if (readEnv("DATABASE_URL")) return false;
  return readEnv("DIVEDAY_RATE_LIMIT_DISABLED") === "1";
}

/**
 * Checks and consumes one token for `key`. Never throws: a store error allows the request
 * (fail-open) but is reported first, damped and awaited.
 */
export async function checkRateLimit(
  key: string,
  config: RateLimitConfig,
  now: number = nowMs(),
  store: RateLimitStore = defaultStore,
): Promise<RateLimitResult> {
  if (rateLimitDisabled()) return { allowed: true, retryAfterMs: 0 };
  try {
    return await store.take(key, config, now);
  } catch (error) {
    await reportStoreFailure(error, store, now);
    return { allowed: true, retryAfterMs: 0 };
  }
}

/** Gives back the token {@link checkRateLimit} spent on `key`, for a bucket only failures drain. Never throws. */
export async function refundRateLimit(
  key: string,
  config: RateLimitConfig,
  now: number = nowMs(),
  store: RateLimitStore = defaultStore,
): Promise<void> {
  if (rateLimitDisabled()) return;
  try {
    await store.refund(key, config, now);
  } catch (error) {
    await reportStoreFailure(error, store, now);
  }
}

/**
 * {@link checkRateLimit}, but a store error refuses: for the doctor's page's date-of-birth unlock,
 * which stands in front of medical answers.
 */
export async function checkRateLimitFailClosed(
  key: string,
  config: RateLimitConfig,
  now: number = nowMs(),
  store: RateLimitStore = defaultStore,
): Promise<RateLimitResult> {
  if (rateLimitDisabled()) return { allowed: true, retryAfterMs: 0 };
  try {
    return await store.take(key, config, now);
  } catch (error) {
    await reportStoreFailure(error, store, now);
    return { allowed: false, retryAfterMs: 60_000 };
  }
}

/** Hashes the parts so a raw token, email or other sensitive value is never a Map key or logged. */
export function rateLimitKey(...parts: Array<string | null | undefined>): string {
  return createHash("sha256")
    .update(parts.map((part) => part ?? "").join("\u0000"))
    .digest("hex");
}

function perHour(capacity: number): RateLimitConfig {
  return { capacity, refillPerMs: capacity / (60 * 60 * 1000) };
}

function perDay(capacity: number): RateLimitConfig {
  return { capacity, refillPerMs: capacity / (24 * 60 * 60 * 1000) };
}

function per15Min(capacity: number): RateLimitConfig {
  return { capacity, refillPerMs: capacity / (15 * 60 * 1000) };
}

/**
 * Every public write boundary's policy, generous for human use.
 * `docs/engineering/rate-limiting-runbook.md` must agree; `rate-limit.test.ts` holds it.
 */
export const RATE_LIMITS = {
  onboard: perHour(5),
  /** Mints a whole seeded demo shop (ADR 20260724-per-visitor-demo-shops). */
  demoCreate: perHour(10),
  /** A key-guessing oracle otherwise. */
  demoQuiet: perHour(10),
  /** Bounds how fast one IP tries dictionary-word demo slugs. */
  demoSwitch: perHour(30),
  signInByIp: per15Min(60),
  signInByEmail: per15Min(8),
  recapUploadByToken: perHour(10),
  /** Catches one visitor spamming many tokens. */
  recapUploadByIp: perHour(30),
  recapUnshareByToken: perHour(20),
  /** Throttles token guessing before the signature is checked. */
  recapUnshareByIp: perHour(60),
  /** Each keystroke is a billed Amazon Location request on the shop's account: bounds spend. */
  addressLookup: perHour(120),
  /** Staff sends outside the shop, per staffer and kind: bounds a compromised session's spam. */
  staffSendByActor: perHour(60),
  waitlistJoin: perHour(10),
  courseInquiry: perHour(10),
  /** A date request's acknowledgment, per typed recipient across shops; past it the send drops. */
  courseInquiryAck: perDay(2),
  /** ADR 20261007-setup-request-form. */
  setupRequestByIp: perHour(5),
  /** Only a throttle: the cap is `SETUP_REQUESTS_PER_HOUR`, counted in `setup_requests`. */
  setupRequestGlobal: perHour(30),
  /** Creates a person row. */
  selfRegisterByIp: perHour(10),
  /** Per shop, so one shop's QR never starves another's counter; sized for a walk-in morning. */
  selfRegisterByShop: perHour(120),
  /** Each read is a paid Claude call on the shop's cap from an anonymous form. */
  cardScanByIp: perHour(10),
  /** Checked fail-closed: bounds how much of the monthly Claude cap the anonymous form can spend. */
  cardScanByShop: perDay(40),
  /** Per recipient, so the shop's identity is not a mail cannon; an empty bucket drops the send, never the registration. */
  selfRegisterEmailByRecipient: perHour(3),
  /** The text twin of the above, keyed on E.164 across every shop. */
  selfRegisterTextByRecipient: perHour(3),
  /** Per shop per day: stops SMS pumping across many numbers. */
  selfRegisterTextByShop: perDay(40),
  /** Per shop and recipient, so the resend control is not a relay; an empty bucket drops the send. */
  contactConfirmationByShop: perHour(3),
  contactConfirmationByRecipient: perHour(3),
  lastMinuteListJoin: perHour(10),
  tipStart: perHour(10),
  /** Each attempt raises a Stripe invoice on the shop's account. */
  packagePurchaseByIp: perHour(10),
  packagePurchaseByEmail: perHour(5),
  /** The unique index caps the review count; this bounds the write rate. */
  reviewSubmitByToken: perHour(10),
  /** Catches one visitor spraying guessed recap tokens. */
  reviewSubmitByIp: perHour(30),
  /** The partial unique index caps live rows; this bounds the write rate. */
  recapPulseByToken: perHour(10),
  recapPulseByIp: perHour(30),
  /** Irreversible and money-moving, so tighter than `capabilityAction`. */
  bookingSelfCancel: perHour(5),
  /** Per booking: the link is shared, so a per-IP bucket alone lets one link fill the boat. */
  readyAddSeatByBooking: perHour(10),
  passwordResetRequestByIp: perHour(30),
  passwordResetRequestByEmail: per15Min(3),
  /** The same anonymous capability-minting shape as the password-reset request. */
  findMyBookingByIp: perHour(30),
  findMyBookingByEmail: per15Min(3),
  /** Consuming a verify/reset/invite/unsubscribe token: a personal link, so tighter than `capabilityAction`. */
  accountTokenAction: perHour(20),
  /** RFC 8058 POSTs, per token rather than the provider's shared IP. */
  oneClickUnsubscribe: perHour(10),
  /** Random tokens each get a fresh bucket, so only this stops a guessing flood; providers share IPs. */
  oneClickUnsubscribeByIp: perHour(300),
  /** A stolen session grinding TOTP codes; disabling two-factor clears the secret on one hit. */
  secondFactorByAccount: per15Min(5),
  /** So one attacker cannot fan out across accounts. */
  secondFactorByIp: per15Min(20),
  booking: perHour(30),
  /** Any capability-token write; looser because a boat's Wi-Fi shares one IP across divers. */
  capabilityAction: perHour(60),
  capabilityDownload: perHour(300),
  calendarFeed: perHour(120),
  /** Every phone on the shop's Wi-Fi shares one address; each code then spends `capabilityAction`. */
  counterAddress: perHour(600),
  /** Its own bucket, so autosave never spends the signature's budget. */
  counterAutosave: perHour(240),
  /** Per booking, not per token: every reissue leaves another dead token aimed at one inbox. */
  waiverLinkResendByBooking: perHour(5),
  /** Per named person, not IP: `docs/engineering/code-notes/lib-platform-rate-limit.md`. */
  declarationByPerson: perHour(5),
  /** Separate from the waiver resend so one rescue never spends the other's budget. */
  readinessLinkResendByBooking: perHour(5),
  /**
   * Per diver, so neither rotating addresses nor a reissued link buys a fresh budget; checked
   * with `checkRateLimitFailClosed`.
   */
  doctorAnswersByPerson: per15Min(5),
  /** Per diver like `doctorAnswersByPerson`; fail-closed in front of a medical upload. */
  doctorFormByPerson: perHour(10),
  /** Public by necessity; bounds ingest spend and how far one source drags an alarmed p75. */
  webVitalsBeacon: perHour(300),
  siteVisitBeacon: perHour(1_200),
  /** Zero per page view once the policy is right, so tighter than the vitals beacon. */
  cspReport: perHour(120),
  walletDeviceLog: perHour(60),
  /** One log line each; two failures in a row stop a "Check all". */
  agencyCheckReportByPerson: perHour(30),
  agencyCheckReportByShop: perHour(120),
  /** Each one emails the typed address. */
  groupListStartByIp: perHour(5),
  /** Each one sends the diver their own link. */
  groupListJoinByIp: perHour(30),
  groupListBoatSendByList: perHour(10),
  groupListNudgeByList: perDay(3),
} as const satisfies Record<string, RateLimitConfig>;

/** One code for every rejection, never revealing which dimension tripped; each caller maps it to copy. */
export const RATE_LIMIT_MESSAGE = "rate_limited";
