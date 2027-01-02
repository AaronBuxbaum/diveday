import { and, eq, inArray, isNotNull, isNull, lt, or, SQL, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { AppDb } from "@/db/client";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import { asText } from "@/db/platform/sql-values";
import type { RetainedTable } from "@/db/schema";
import {
  accountPasskeyChallenges,
  accountSessions,
  accountSignInChallenges,
  activityEvents,
  assistResults,
  bookingCapabilities,
  bookingPaymentEvents,
  bookings,
  capabilities,
  claudeCallContent,
  claudeUsage,
  crewNotices,
  demoEntries,
  demoPreviews,
  departureNotes,
  emailBounces,
  formDrafts,
  groupLists,
  inboundMessages,
  incidentReports,
  includingDeleted,
  integrationEvents,
  integrationOauthStates,
  lostItems,
  notificationDeliveries,
  notificationSendQueue,
  pageSpeeds,
  pushSubscriptions,
  retentionPruneState,
  setupRequests,
  shopBackupDeliveryClaims,
  shopContactEmailConfirmationTokens,
  siteVisits,
  staffReplies,
  stripeWebhookEvents,
  todayReadMarks,
  tripReadMarks,
  tripsWithDeleted,
  waiverDeliveries,
  walletPasses,
  walletPassRegistrations,
  websiteSetupDrafts,
  weeklyDigestSends,
  whatsAppDeliveredUsage,
} from "@/db/schema/index";
import { purposesNaming } from "@/lib/accounts/capabilities";
import { log } from "@/lib/platform/log";
import { keysOf } from "@/lib/platform/typed-record";
import { DESK_ONLY_CODES } from "@/lib/records/activity";
import { nowDate } from "@/lib/time/clock";
import {
  ACCOUNT_TOKEN_RETENTION_DAYS,
  deskLineRetentionCutoff,
  dietaryNoteCutoff,
  PRUNE_BATCH_LIMIT,
  RETENTION_DAYS,
  retentionCutoff,
} from "./rules";

/**
 * Delete rows past their windows (ADR 20260803-append-only-retention); `rules.ts` owns the windows, this
 * maps each to its clock and extra eligibility. Each arm is bounded per batch, time bounds admission, and
 * arm failures are independent. Live credentials and legal holds are never eligible.
 */
type PruneOutcome = {
  table: RetainedTable;
  deleted: number;
  /** The time budget ended before proving the table drained; logged as `cron_retention.prune_capped`. */
  capped: boolean;
  failed: boolean;
  /** Eligibility is unknown, not proven drained. */
  skipped: boolean;
  retentionDays: number;
};

export type PruneSummary = {
  outcomes: PruneOutcome[];
  totalDeleted: number;
  failedTables: RetainedTable[];
  skippedTables: RetainedTable[];
};

/** Measured from the departure's own start; the booking stays. */
export async function clearExpiredDietaryNotes(
  db: AppDb,
  now: Date,
  batchLimit: number = PRUNE_BATCH_LIMIT,
): Promise<number> {
  // Eligibility read at this statement's snapshot; RETURNING counts only this statement's changes.
  const eligible = db
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(isNotNull(bookings.dietaryNote), lt(tripsWithDeleted.startsAt, dietaryNoteCutoff(now))),
    )
    .limit(batchLimit);
  const cleared = await db
    .update(bookings)
    .set({ dietaryNote: null })
    .where(and(isNotNull(bookings.dietaryNote), inArray(bookings.id, eligible)))
    .returning({ id: bookings.id });
  return cleared.length;
}

export type DietaryRetentionSummary = { cleared: number; capped: boolean; failed: boolean };

const DIETARY_RETENTION_TIME_BUDGET_MS = 45_000;

/**
 * The budget bounds batch admission, not statement duration; a full last batch counts as capped. Errors
 * return a failed outcome with no database text.
 */
export async function drainExpiredDietaryNotes(
  db: AppDb,
  opts: { now?: Date; budgetMs?: number; batchLimit?: number } = {},
): Promise<DietaryRetentionSummary> {
  const now = opts.now ?? nowDate();
  const budgetMs = opts.budgetMs ?? DIETARY_RETENTION_TIME_BUDGET_MS;
  const batchLimit = opts.batchLimit ?? PRUNE_BATCH_LIMIT;
  const started = performance.now();
  let cleared = 0;
  while (performance.now() - started < budgetMs) {
    try {
      const batch = await clearExpiredDietaryNotes(db, now, batchLimit);
      cleared += batch;
      if (batch < batchLimit) return { cleared, capped: false, failed: false };
    } catch {
      // A driver error may quote the note.
      return { cleared, capped: false, failed: true };
    }
  }
  return { cleared, capped: true, failed: false };
}

export type ClaudeCallContentRetentionSummary = {
  deleted: number;
  capped: boolean;
  failed: boolean;
};

const CLAUDE_CALL_CONTENT_RETENTION_TIME_BUDGET_MS = 5_000;

/**
 * Daily, on its own budget, so a table backlog cannot delay it (ADR 20261023-claude-call-content).
 */
export async function drainExpiredClaudeCallContent(
  db: AppDb,
  opts: { now?: Date; budgetMs?: number; batchLimit?: number } = {},
): Promise<ClaudeCallContentRetentionSummary> {
  const now = opts.now ?? nowDate();
  const budgetMs = opts.budgetMs ?? CLAUDE_CALL_CONTENT_RETENTION_TIME_BUDGET_MS;
  const batchLimit = opts.batchLimit ?? PRUNE_BATCH_LIMIT;
  const started = performance.now();
  let deleted = 0;
  while (performance.now() - started < budgetMs) {
    const batch = await pruneBatch(
      db,
      "claude_call_content",
      PRUNE_ARMS.claude_call_content,
      now,
      batchLimit,
    );
    deleted += batch.deleted;
    if (batch.failed) return { deleted, capped: false, failed: true };
    if (!batch.capped) return { deleted, capped: false, failed: false };
  }
  return { deleted, capped: true, failed: false };
}

/** Drizzle's `lt` takes a column or an `SQL`, never the union. */
function olderThan(clock: PgColumn | SQL, cutoff: Date): SQL {
  return clock instanceof SQL ? lt(clock, cutoff) : lt(clock, cutoff);
}

export function retentionIdentityMatches(id: PgColumn | SQL, ids: unknown[]): SQL {
  if (id instanceof SQL) return inArray(id, ids);
  return inArray(id, ids);
}

/**
 * Selects at most `batchLimit` candidates and re-checks them when deleting, so a committed legal hold
 * survives a wait on its report's lock.
 */
async function pruneBatch(
  db: AppDb,
  table: RetainedTable,
  arm: PruneArm,
  now: Date,
  batchLimit: number = PRUNE_BATCH_LIMIT,
): Promise<PruneOutcome> {
  const retentionDays = RETENTION_DAYS[table];
  const eligible = and(
    or(olderThan(arm.clock, retentionCutoff(table, now)), arm.sooner?.(now)),
    arm.extraWhere,
  );
  try {
    const rows = await db.select({ id: arm.id }).from(arm.from).where(eligible).limit(batchLimit);
    if (rows.length === 0) {
      return { table, deleted: 0, capped: false, failed: false, skipped: false, retentionDays };
    }
    const deleted = await db
      .delete(arm.from)
      .where(
        and(
          retentionIdentityMatches(
            arm.id,
            rows.map((row) => row.id),
          ),
          eligible,
        ),
      )
      .returning({ id: arm.id });
    return {
      table,
      deleted: deleted.length,
      capped: rows.length >= batchLimit,
      failed: false,
      skipped: false,
      retentionDays,
    };
  } catch {
    // The table code only: medical and payment data are one table over.
    log("retention.prune_failed", "error", { table });
    return { table, deleted: 0, capped: false, failed: true, skipped: false, retentionDays };
  }
}

/**
 * Which column each window runs from; `extraWhere` is what the clock alone must not take.
 * `store.windows.test.ts` proves every arm deletes exactly the stale row.
 */
type PruneArm = {
  from: PgTable;
  id: PgColumn | SQL;
  clock: PgColumn | SQL;
  extraWhere?: SQL;
  /** A shorter per-code window (`activityRetentionDays`). */
  sooner?: (now: Date) => SQL | undefined;
};

export const PRUNE_ARMS = {
  // `occurred_at`: the window must outlast Stripe's retry horizon, measured from the event.
  stripe_webhook_events: {
    from: stripeWebhookEvents,
    id: stripeWebhookEvents.id,
    clock: stripeWebhookEvents.occurredAt,
  },
  integration_events: {
    from: integrationEvents,
    id: integrationEvents.id,
    clock: integrationEvents.createdAt,
  },
  integration_oauth_states: {
    from: integrationOauthStates,
    id: integrationOauthStates.id,
    clock: integrationOauthStates.expiresAt,
  },
  // A retry refreshes `attempted_at` in place.
  whatsapp_delivered_usage: {
    from: whatsAppDeliveredUsage,
    id: whatsAppDeliveredUsage.id,
    clock: whatsAppDeliveredUsage.deliveredAt,
  },
  notification_deliveries: {
    from: notificationDeliveries,
    id: notificationDeliveries.id,
    clock: notificationDeliveries.attemptedAt,
  },
  activity_events: {
    from: activityEvents,
    id: activityEvents.id,
    clock: activityEvents.occurredAt,
    sooner: (now) =>
      and(
        inArray(activityEvents.code, [...DESK_ONLY_CODES]),
        lt(activityEvents.occurredAt, deskLineRetentionCutoff(now)),
      ),
  },
  // A session past its `expires_at` is already refused; its step-up grants cascade.
  account_sign_in_challenges: {
    from: accountSignInChallenges,
    id: accountSignInChallenges.id,
    clock: accountSignInChallenges.expiresAt,
  },
  account_passkey_challenges: {
    from: accountPasskeyChallenges,
    id: accountPasskeyChallenges.id,
    clock: accountPasskeyChallenges.expiresAt,
  },
  account_sessions: {
    from: accountSessions,
    id: accountSessions.id,
    clock: accountSessions.expiresAt,
  },
  // From each link's own `expires_at`, so a live link is never eligible.
  shop_contact_email_confirmation_tokens: {
    from: shopContactEmailConfirmationTokens,
    id: shopContactEmailConfirmationTokens.id,
    clock: shopContactEmailConfirmationTokens.expiresAt,
  },
  // Mailed links from `issued_at`; the Monday opt-out links and the account tokens get their own clocks,
  // shifted by the difference so one table window serves all. Account tokens run from `expires_at`.
  capabilities: {
    from: capabilities,
    id: capabilities.id,
    clock: sql`case when ${capabilities.purpose} = 'weekly_digest_unsubscribe' then ${capabilities.issuedAt} + make_interval(days => ${sql.raw(String(RETENTION_DAYS.weekly_digest_sends - RETENTION_DAYS.capabilities))}) when ${capabilities.userAccountId} is not null or ${capabilities.purpose} in ('diver_sign_in', 'diver_session') then ${capabilities.expiresAt} + make_interval(days => ${sql.raw(String(ACCOUNT_TOKEN_RETENTION_DAYS - RETENTION_DAYS.capabilities))}) else ${capabilities.issuedAt} end`,
    extraWhere: inArray(capabilities.purpose, [
      ...purposesNaming("shop_address"),
      ...purposesNaming("user_account"),
      ...purposesNaming("waiver_record"),
      "weekly_digest_unsubscribe",
      // ADR 20261125-diver-sign-in: the account tokens' clock.
      "diver_sign_in",
      "diver_session",
    ]),
  },
  // `expires_at` only, never `revoked_at` (H-20260916-far-deletion-promise-reach).
  booking_capabilities: {
    from: bookingCapabilities,
    id: bookingCapabilities.id,
    clock: bookingCapabilities.expiresAt,
  },
  booking_payment_events: {
    from: bookingPaymentEvents,
    id: bookingPaymentEvents.id,
    clock: bookingPaymentEvents.occurredAt,
    extraWhere: sql`exists (select 1 from booking_payment_events newer where newer.shop_id = ${bookingPaymentEvents.shopId} and newer.booking_id = ${bookingPaymentEvents.bookingId} and newer.source_kind is not distinct from ${bookingPaymentEvents.sourceKind} and newer.checkout_id is not distinct from ${bookingPaymentEvents.checkoutId} and newer.order_id is not distinct from ${bookingPaymentEvents.orderId} and (newer.occurred_at, newer.seq) > (${bookingPaymentEvents.occurredAt}, ${bookingPaymentEvents.seq}))`,
  },
  // ADR 20261204-staff-alerts-follow-the-person.
  push_subscriptions: {
    from: pushSubscriptions,
    id: pushSubscriptions.id,
    clock: pushSubscriptions.confirmedAt,
  },
  // The opt-out link is a capability, so it outlives the claim.
  weekly_digest_sends: {
    from: weeklyDigestSends,
    id: weeklyDigestSends.id,
    clock: weeklyDigestSends.createdAt,
  },
  // The composite expression keeps a delete to one shop/week.
  shop_backup_delivery_claims: {
    from: shopBackupDeliveryClaims,
    id: sql`${shopBackupDeliveryClaims.shopId}::text || ':' || ${shopBackupDeliveryClaims.periodKey}`.mapWith(
      asText,
    ),
    clock: sql`coalesce(${shopBackupDeliveryClaims.completedAt}, ${shopBackupDeliveryClaims.leaseUntil})`,
    extraWhere: or(
      isNotNull(shopBackupDeliveryClaims.completedAt),
      isNotNull(shopBackupDeliveryClaims.leaseUntil),
    ),
  },
  claude_usage: {
    from: claudeUsage,
    id: claudeUsage.id,
    clock: claudeUsage.createdAt,
  },
  claude_call_content: {
    from: claudeCallContent,
    id: claudeCallContent.id,
    clock: claudeCallContent.createdAt,
  },
  assist_results: {
    from: assistResults,
    id: assistResults.id,
    clock: assistResults.updatedAt,
  },
  website_setup_drafts: {
    from: websiteSetupDrafts,
    id: websiteSetupDrafts.shopId,
    clock: websiteSetupDrafts.readAt,
  },
  crew_notices: {
    from: crewNotices,
    id: crewNotices.id,
    clock: crewNotices.createdAt,
  },
  // A `queued`, `processing` or parked row never matches (`drainableStatus`).
  notification_send_queue: {
    from: notificationSendQueue,
    id: notificationSendQueue.id,
    clock: notificationSendQueue.updatedAt,
    extraWhere: and(
      inArray(notificationSendQueue.status, ["sent", "failed"]),
      isNull(notificationSendQueue.payloadSealed),
    ),
  },
  // A new send replaces the row and moves `attempted_at`.
  waiver_deliveries: {
    from: waiverDeliveries,
    id: waiverDeliveries.id,
    clock: waiverDeliveries.attemptedAt,
  },
  setup_requests: {
    from: setupRequests,
    id: setupRequests.id,
    clock: setupRequests.createdAt,
  },
  email_bounces: {
    from: emailBounces,
    id: emailBounces.id,
    clock: emailBounces.occurredAt,
  },
  // `resolved_at` is both the clock and the filter.
  lost_items: {
    from: lostItems,
    id: lostItems.id,
    clock: lostItems.resolvedAt,
    extraWhere: isNotNull(lostItems.resolvedAt),
  },
  departure_notes: {
    from: departureNotes,
    id: departureNotes.id,
    clock: departureNotes.sentAt,
  },
  // ADR 20260906-before-you-ask.
  form_drafts: {
    from: formDrafts,
    id: formDrafts.id,
    clock: formDrafts.savedAt,
  },
  demo_entries: {
    from: demoEntries,
    id: demoEntries.id,
    clock: demoEntries.enteredAt,
  },
  demo_previews: {
    from: demoPreviews,
    id: demoPreviews.id,
    clock: demoPreviews.createdAt,
  },
  site_visits: {
    from: siteVisits,
    id: siteVisits.id,
    clock: siteVisits.visitedAt,
  },
  page_speeds: {
    from: pageSpeeds,
    id: pageSpeeds.id,
    clock: pageSpeeds.measuredAt,
  },
  // `last_seen_at`: a mark a staffer keeps moving is live state.
  trip_read_marks: {
    from: tripReadMarks,
    id: tripReadMarks.id,
    clock: tripReadMarks.lastSeenAt,
  },
  today_read_marks: {
    from: todayReadMarks,
    id: todayReadMarks.id,
    clock: todayReadMarks.lastSeenAt,
  },
  // Replies first, so a half-pruned thread never reads as unanswered (ADR 20260907-two-way-inbox).
  staff_replies: {
    from: staffReplies,
    id: staffReplies.id,
    clock: staffReplies.sentAt,
  },
  inbound_messages: {
    from: inboundMessages,
    id: inboundMessages.id,
    clock: inboundMessages.receivedAt,
  },
  // A report under a legal hold is skipped (ADR 20261012-incident-reports).
  incident_reports: {
    from: incidentReports,
    id: incidentReports.id,
    clock: sql`coalesce(${incidentReports.occurredAt}, ${incidentReports.createdAt})`,
    extraWhere: isNull(incidentReports.legalHoldAt),
  },
  // Append new arms: the durable cursor depends on this order.
  wallet_pass_registrations: {
    from: walletPassRegistrations,
    id: walletPassRegistrations.id,
    clock: sql`(select (${walletPasses.contentJson}->>'expirationDate')::timestamptz from ${walletPasses} where ${walletPasses.id} = ${walletPassRegistrations.passId} and ${walletPasses.shopId} = ${walletPassRegistrations.shopId})`,
  },
  group_lists: {
    from: groupLists,
    id: groupLists.id,
    clock: sql`least(${groupLists.tripDate}::timestamptz, coalesce(${groupLists.deletedAt}, 'infinity'::timestamptz))`,
  },
} satisfies Record<RetainedTable, PruneArm>;

/** Within the route's 60-second ceiling. */
export const PRUNE_TIME_BUDGET_MS = 45_000;

const TABLES = keysOf(PRUNE_ARMS);
const tableNames: readonly string[] = TABLES;
const FIRST_TABLE: RetainedTable = "stripe_webhook_events";

/** One initialization per run, separate from the short reservation transaction. */
export async function initializeRetentionPruneState(db: AppDb): Promise<void> {
  await db
    .insert(retentionPruneState)
    .values({ id: "weekly", nextTable: FIRST_TABLE })
    .onConflictDoNothing();
}

/**
 * Reserve the first pending table at or after the durable cursor and commit before any destructive work,
 * so a killed batch gives the next table priority. Unknown codes recover at the first table.
 */
export async function reserveRetentionPruneTable(
  db: AppDb,
  pending: ReadonlySet<RetainedTable>,
): Promise<RetainedTable> {
  return db.transaction(async (tx) => {
    await boundLockWaits(tx);
    const [state] = await tx
      .select()
      .from(retentionPruneState)
      .where(eq(retentionPruneState.id, "weekly"))
      .for("update");
    if (!state) throw new Error("retention_prune_state_missing");
    const cursor = tableNames.indexOf(state.nextTable);
    const start = cursor < 0 ? 0 : cursor;
    for (let offset = 0; offset < TABLES.length; offset += 1) {
      const index = (start + offset) % TABLES.length;
      const table = TABLES[index];
      if (table && pending.has(table)) {
        await tx
          .update(retentionPruneState)
          .set({ nextTable: TABLES[(index + 1) % TABLES.length] ?? FIRST_TABLE })
          .where(eq(retentionPruneState.id, "weekly"));
        return table;
      }
    }
    throw new Error("retention_prune_pending_empty");
  });
}

/**
 * One batch per pending table per round, reservations committed first. Elapsed time bounds admission, not
 * execution. Call with the database, never a transaction: progress must survive termination.
 */
export async function pruneExpiredRecords(
  db: AppDb,
  opts: { now?: Date; budgetMs?: number; batchLimit?: number } = {},
): Promise<PruneSummary> {
  const now = opts.now ?? nowDate();
  const budgetMs = opts.budgetMs ?? PRUNE_TIME_BUDGET_MS;
  const batchLimit = opts.batchLimit ?? PRUNE_BATCH_LIMIT;
  const started = performance.now();
  const withinBudget = () => performance.now() - started < budgetMs;
  const outcomes: PruneOutcome[] = TABLES.map((table) => ({
    table,
    deleted: 0,
    capped: false,
    failed: false,
    skipped: true,
    retentionDays: RETENTION_DAYS[table],
  }));
  const byTable = new Map(outcomes.map((outcome) => [outcome.table, outcome]));
  let pending = new Set(TABLES);
  if (withinBudget()) {
    await initializeRetentionPruneState(db);
    while (pending.size > 0 && withinBudget()) {
      const table = await reserveRetentionPruneTable(db, pending);
      if (!withinBudget()) break;
      pending.delete(table);
      const before = byTable.get(table);
      if (!before) throw new Error("retention_prune_outcome_missing");
      const batch = await pruneBatch(db, table, PRUNE_ARMS[table], now, batchLimit);
      Object.assign(before, batch, { deleted: before.deleted + batch.deleted });
      if (pending.size === 0) {
        pending = new Set(
          outcomes
            .filter((outcome) => outcome.capped && !outcome.failed)
            .map((outcome) => outcome.table),
        );
      }
    }
  }
  return {
    outcomes,
    totalDeleted: outcomes.reduce((sum, outcome) => sum + outcome.deleted, 0),
    failedTables: outcomes.filter((outcome) => outcome.failed).map((outcome) => outcome.table),
    skippedTables: outcomes.filter((outcome) => outcome.skipped).map((outcome) => outcome.table),
  };
}
