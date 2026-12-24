import { and, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { ownerLogins } from "@/db/accounts/owner-logins";
import type { AppDb } from "@/db/client";
import { sendNotification } from "@/db/messages/notifications";
import { pushTripAlert } from "@/db/messages/push-subscriptions";
import { stopListedSmsProvider } from "@/db/messages/sms-opt-outs";
import {
  leaseClaim,
  leaseCleared,
  leaseFree,
  leaseHeldBy,
  missingAlertLease,
  missingAllClearLease,
} from "@/db/platform/lease";
import {
  incidentReports,
  includingDeleted,
  people,
  shops,
  trips,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema";
import { notRehearsal } from "@/db/trips/trips-live";
import {
  missingDiverAllClearText,
  missingDiverPush,
  missingDiverText,
  type NotificationProvider,
  notificationTripTitle,
  publicAppUrl,
  recipientLocale,
  type SmsProvider,
  smsProviderFromEnvironment,
  textOwnersOnce,
} from "@/lib/messages/notifications";
import { log } from "@/lib/platform/log";
import { shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";
import {
  alarmReached,
  claimAlarmText,
  claimAllClearText,
  recordAlarmAttempt,
  recordAlarmOutcome,
  recordAllClearSent,
  textedAndNotCleared,
  toldAndNotCleared,
} from "./incident-alert-recipients";
import { affectedSubjects, rollCallHasThemBack } from "./missing-subject";

/**
 * **A filed report of a missing diver tells the owners at once**
 * (H-20261016-missing-diver-report-alerts, the stale roll-call alert it rides beside is
 * H-20261014-stale-roll-call-recipients, `src/features/boarding/roll-call-alerts/store.ts`).
 * Whoever filed the report chose "missing
 * diver" on purpose, so the shop does not wait for the roll call to go stale:
 * every active owner gets one email, and the devices following the
 * departure's manifest one push, for each report.
 *
 * The same recipients as the stale alert, re-read live at send time
 * (`ownerLogins`, `pushTripAlert`): a demoted owner, a disabled login or a
 * follower who left hears nothing. The shop's shore contact is not included:
 * their consent was given for the stale roll-call alert (H-20261014-stale-roll-call-recipients) and this is
 * not that message.
 *
 * **Counts nothing, names nobody.** The mail says a missing diver was reported
 * on this departure and when it happened, with a link to the report behind the
 * staff sign-in and one to the emergency reference; the report is personal and
 * medical data.
 *
 * Each owner with a textable phone is texted at most once per report (H-20261220-text-owners-missing-diver).
 *
 * **Told means every owner's email was sent.** A push or a text is an extra and never
 * counts: a report whose owners were not all emailed is tried again, for the
 * owners not reached yet. Each sent email writes its owner into
 * `incident_alert_recipients` at once, which is what a
 * retry skips and what the all-clear is sent to. The pass takes a report under
 * a lease (`missing_alert_lease_until`, a conditional update, so two passes never
 * send at once) and writes `missing_alert_sent_at` only when every current
 * owner has been reached. A failure gives
 * the lease back at once; a crash leaves it to run out
 * (`MISSING_DIVER_LEASE_MS`), so no failure loses the alert. Filing a report
 * calls this for that report; the hourly crew-notices pass calls it for every
 * filed report of the last few hours, which is the retry, and says so to the
 * cron monitor when one stays unalerted (`overdue`).
 *
 * **Raised from the roll call, or filed**: "Missing diver, alert
 * owners now" stamps a draft `missing_alert_raised_at`, and it is told exactly
 * as a filed report is, from the raise; filing it afterwards sends nothing
 * new. A report marked found (`missing_found_at`) is never told: a found diver
 * must not wake anybody. Its all-clear is `sendMissingDiverAllClear` below.
 *
 * A report of something that happened long before it was filed
 * (`MISSING_DIVER_PUSH_STALE_MS`), or filed a while ago, goes by email only: a
 * push to the whole manifest's followers is for a diver who may be missing now.
 * Never for a rehearsal, a cancelled departure or a demo shop, and never for a
 * report that is a draft, discarded, or any other kind.
 */

/** How far back the hourly pass looks for a filed report whose owners were never told. */
export const MISSING_DIVER_ALERT_LOOKBACK_MS = 6 * 60 * 60 * 1000;

/** How long a pass holds a report before another may take it: past any send, short of the cron. */
export const MISSING_DIVER_LEASE_MS = 10 * 60 * 1000;

/** An incident this long before the report was filed is history, not an emergency: email only. */
const MISSING_DIVER_PUSH_STALE_MS = 6 * 60 * 60 * 1000;

/** The push goes with the first sends only; a retry later than this emails alone. */
const MISSING_DIVER_PUSH_WINDOW_MS = 15 * 60 * 1000;

/** The hourly pass retries an all-clear still owed to an owner for this long after Found. */
const ALL_CLEAR_RETRY_MS = 24 * 60 * 60 * 1000;

/** How long an all-clear run holds the report before another may take it. */
const ALL_CLEAR_LEASE_MS = 10 * 60 * 1000;

/** A filed report still not sent this long after filing is told to the cron monitor. */
export const MISSING_DIVER_OVERDUE_MS = 30 * 60 * 1000;

export type MissingDiverAlertSummary = {
  checked: number;
  /** Reports whose owners this pass told. */
  alerted: number;
  emails: number;
  texts: number;
  pushes: number;
  /** Leases given back because an owner email, or all of them, did not go. */
  released: number;
  /** Reports still not told, filed longer ago than `MISSING_DIVER_OVERDUE_MS`. */
  overdue: number;
  /** Found reports whose all-clear this pass tried again for owners still owed one. */
  allClearsRetried: number;
};

type DueReport = Awaited<ReturnType<typeof alertsDue>>[number];

/** One pass over the reports: how it sends, what it has counted, and the first throw it met. */
type AlertPass = {
  now: Date;
  origin: string;
  provider?: NotificationProvider;
  smsProvider?: SmsProvider;
  sms: SmsProvider;
  summary: MissingDiverAlertSummary;
  failure: unknown;
};

function alertsDue(db: AppDb, reportId: string | undefined, now: Date) {
  const lookbackFrom = new Date(now.getTime() - MISSING_DIVER_ALERT_LOOKBACK_MS);
  return db
    .select({
      id: incidentReports.id,
      shopId: incidentReports.shopId,
      tripId: incidentReports.tripId,
      tripTitle: trips.title,
      filedAt: incidentReports.filedAt,
      raisedAt: incidentReports.missingAlertRaisedAt,
      occurredAt: incidentReports.occurredAt,
      slug: shops.slug,
      shopName: shops.name,
      defaultLocale: shops.defaultLocale,
      timezone: shops.timezone,
    })
    .from(incidentReports)
    .innerJoin(
      trips,
      and(eq(trips.id, incidentReports.tripId), eq(trips.shopId, incidentReports.shopId)),
    )
    .innerJoin(shops, eq(shops.id, incidentReports.shopId))
    .where(
      and(
        reportId ? eq(incidentReports.id, reportId) : undefined,
        alertStands,
        isNull(incidentReports.missingAlertSentAt),
        leaseFree(missingAlertLease, now),
        or(
          gte(incidentReports.filedAt, lookbackFrom),
          gte(incidentReports.missingAlertRaisedAt, lookbackFrom),
        ),
        // A cancelled departure never pages (as the stale roll-call alert).
        eq(trips.status, "scheduled"),
        // A rehearsal sends nothing to anyone (ADR 20261012-rehearsal-departures).
        notRehearsal(trips),
        // A demo shop's owner's address is anybody's.
        eq(shops.isDemo, false),
      ),
    );
}

function isOverdue(report: DueReport, now: Date): boolean {
  const startedAt = alertStartedAt(report);
  return startedAt !== null && startedAt <= new Date(now.getTime() - MISSING_DIVER_OVERDUE_MS);
}

/** Take the report's lease, or null when another pass holds it or it no longer needs one. */
async function claimAlert(db: AppDb, report: DueReport, now: Date) {
  const lease = leaseClaim(missingAlertLease, now, MISSING_DIVER_LEASE_MS);
  const claimed = await db
    .update(incidentReports)
    .set(lease.set)
    .where(
      and(
        eq(incidentReports.id, report.id),
        eq(incidentReports.shopId, report.shopId),
        alertStands,
        isNull(incidentReports.missingAlertSentAt),
        leaseFree(missingAlertLease, now),
      ),
    )
    .returning({ id: incidentReports.id });
  return claimed.length === 0 ? null : lease;
}

/** Email every owner an earlier pass has not reached; true once every owner has been told. */
async function emailOwners(
  db: AppDb,
  pass: AlertPass,
  report: DueReport,
  owners: Awaited<ReturnType<typeof ownerLogins>>,
  reportPath: string,
): Promise<boolean> {
  const { now, origin } = pass;
  const emergencyPath = shopPath(report.slug, "settings", "emergency-reference");
  const tripTitle = notificationTripTitle(report.tripTitle);
  // Who an earlier pass already reached: a retry pages only
  // the owners it has not, so nobody gets the alarm twice.
  const reached = new Set(await alarmReached(db, report));
  for (const owner of owners) {
    if (reached.has(owner.personId)) continue;
    // Found meanwhile: no owner gets the alarm after the all-clear.
    if (await foundSince(db, report)) break;
    // Written down before the send: if this process dies before
    // the outcome is recorded, the all-clear still goes to this owner.
    await recordAlarmAttempt(db, report, owner.personId);
    const delivery = await sendNotification(
      db,
      {
        kind: "incident_missing_diver",
        shopId: report.shopId,
        personId: owner.personId,
        tripId: report.tripId,
        incidentReportId: report.id,
        to: owner.email,
        locale: recipientLocale(owner.locale, report.defaultLocale),
        recipientName: owner.fullName,
        shopName: report.shopName,
        tripTitle,
        reportedAt: report.occurredAt ?? alertStartedAt(report) ?? now,
        timezone: report.timezone,
        reportUrl: `${origin}${reportPath}`,
        emergencyUrl: `${origin}${emergencyPath}`,
      },
      pass.provider,
    );
    const sent = delivery.status === "sent";
    if (sent) {
      pass.summary.emails += 1;
      reached.add(owner.personId);
    }
    await recordOutcome(db, report, owner.personId, sent, {
      origin,
      provider: pass.provider,
      smsProvider: pass.smsProvider,
    });
  }
  return owners.length > 0 && owners.every((owner) => reached.has(owner.personId));
}

/** Text the owners about a diver who may be missing now, and the all-clear if they were found meanwhile. */
async function textOwners(
  db: AppDb,
  pass: AlertPass,
  report: DueReport,
  owners: Awaited<ReturnType<typeof ownerLogins>>,
  words: Parameters<typeof missingDiverText>[1],
): Promise<void> {
  const { origin, sms } = pass;
  const texts = await textOwnersOnce({
    owners,
    sms,
    claim: (personId) => claimAlarmText(db, report, personId),
    body: (locale) => missingDiverText(recipientLocale(locale, report.defaultLocale), words),
    stop: () => foundSince(db, report),
  });
  pass.summary.texts += texts.sent;
  if (texts.failed > 0) {
    log("incident.missing_diver_text_failed", "warn", { reportId: report.id, ...texts });
  }
  if (texts.sent + texts.failed > 0 && (await foundSince(db, report))) {
    await sendMissingDiverAllClear(db, {
      shopId: report.shopId,
      reportId: report.id,
      origin,
      provider: pass.provider,
      smsProvider: pass.smsProvider,
    });
  }
}

/** Mark the report told, or give its lease back so the next pass tries again. */
async function settleAlertLease(
  db: AppDb,
  pass: AlertPass,
  report: DueReport,
  lease: ReturnType<typeof leaseClaim>,
  ownersTold: boolean,
): Promise<void> {
  const { now, summary } = pass;
  if (ownersTold) {
    await db
      .update(incidentReports)
      .set({ missingAlertSentAt: now, ...leaseCleared(missingAlertLease) })
      .where(and(eq(incidentReports.id, report.id), leaseHeldBy(missingAlertLease, lease.token)));
    summary.alerted += 1;
  } else {
    await db
      .update(incidentReports)
      .set(leaseCleared(missingAlertLease))
      .where(and(eq(incidentReports.id, report.id), leaseHeldBy(missingAlertLease, lease.token)));
    summary.released += 1;
    if (isOverdue(report, now)) summary.overdue += 1;
  }
}

async function alertOwners(db: AppDb, pass: AlertPass, report: DueReport): Promise<void> {
  const { now, origin, summary } = pass;
  // Raised from the roll call, and the roll call has them back since
  //: nobody is paged for a diver already aboard.
  if (report.raisedAt) {
    const subjects = await affectedSubjects(db, report.shopId, report.id);
    if (await rollCallHasThemBack(db, { ...report, subjects })) return;
  }
  const lease = await claimAlert(db, report, now);
  if (!lease) return;
  let ownersTold = false;
  try {
    const reportPath = shopPath(report.slug, "trips", report.tripId, "incidents", report.id);
    // `trips.title` is unbounded and the kind caps it: clipped here, so a
    // long title shortens the subject rather than failing every send.
    const tripTitle = notificationTripTitle(report.tripTitle);
    const owners = await ownerLogins(db, report.shopId);
    ownersTold = await emailOwners(db, pass, report, owners, reportPath);
    if (missingNow(report)) {
      const words = {
        shopName: report.shopName,
        title: tripTitle,
        url: `${origin}${reportPath}`,
      };
      await textOwners(db, pass, report, owners, words);
    }
    // Found meanwhile: the boat's followers are not woken for a diver already found.
    if (withinPushWindow(report, now) && !(await foundSince(db, report))) {
      const pushes = await pushTripAlert(db, report.shopId, report.tripId, {
        url: reportPath,
        words: (locale) => missingDiverPush(locale, { title: tripTitle }),
      });
      summary.pushes += pushes;
    }
  } catch (error) {
    // The next report still gets its pass; the throw reaches the caller
    // once the pass is done.
    pass.failure ??= error;
  } finally {
    await settleAlertLease(db, pass, report, lease, ownersTold);
  }
}

/** The all-clear's retry: a found report still owing an owner theirs. */
async function retryAllClears(db: AppDb, pass: AlertPass): Promise<void> {
  const { now, origin } = pass;
  const owing = await db
    .select({ id: incidentReports.id, shopId: incidentReports.shopId })
    .from(incidentReports)
    .where(
      and(
        eq(incidentReports.kind, "missing_diver"),
        isNotNull(incidentReports.missingAllClearClaimedAt),
        isNull(incidentReports.missingAllClearSentAt),
        isNull(incidentReports.deletedAt),
        gte(incidentReports.missingFoundAt, new Date(now.getTime() - ALL_CLEAR_RETRY_MS)),
      ),
    );
  for (const report of owing) {
    try {
      await sendMissingDiverAllClear(db, {
        shopId: report.shopId,
        reportId: report.id,
        now,
        origin,
        provider: pass.provider,
        smsProvider: pass.smsProvider,
      });
      pass.summary.allClearsRetried += 1;
    } catch (error) {
      pass.failure ??= error;
    }
  }
}

export async function sendMissingDiverAlerts(
  db: AppDb,
  input: {
    /** Only this report: the one just filed. Omitted, every filed report of the lookback. */
    reportId?: string;
    now?: Date;
    origin?: string | null;
    provider?: NotificationProvider;
    smsProvider?: SmsProvider;
  } = {},
): Promise<MissingDiverAlertSummary> {
  const now = input.now ?? nowDate();
  const summary: MissingDiverAlertSummary = {
    checked: 0,
    alerted: 0,
    emails: 0,
    texts: 0,
    pushes: 0,
    released: 0,
    overdue: 0,
    allClearsRetried: 0,
  };
  const origin = input.origin === undefined ? publicAppUrl() : input.origin;
  const due = await alertsDue(db, input.reportId, now);
  summary.checked = due.length;
  if (!origin) {
    // Nothing can be linked, so nothing is sent: said loudly, because a filed
    // report is waiting on it. Counts only, never a name.
    if (due.length > 0)
      log("incident.missing_diver_alert_no_origin", "error", { reports: due.length });
    summary.overdue = due.filter((report) => isOverdue(report, now)).length;
    return summary;
  }
  const pass: AlertPass = {
    now,
    origin,
    provider: input.provider,
    smsProvider: input.smsProvider,
    sms: stopListedSmsProvider(db, input.smsProvider ?? smsProviderFromEnvironment()),
    summary,
    failure: undefined,
  };
  for (const report of due) await alertOwners(db, pass, report);
  if (!input.reportId) await retryAllClears(db, pass);
  // Ids and counts only — never a name or an address.
  log("incident.missing_diver_alert_pass", "info", summary);
  if (pass.failure !== undefined) throw pass.failure;
  return summary;
}

/**
 * A report whose owners are owed the alert: a missing-diver report, filed or
 * raised from the roll call, not discarded, not found.
 */
const alertStands = and(
  eq(incidentReports.kind, "missing_diver"),
  or(eq(incidentReports.status, "filed"), isNotNull(incidentReports.missingAlertRaisedAt)),
  isNull(incidentReports.deletedAt),
  isNull(incidentReports.missingFoundAt),
);

/** Whether the report was marked found since this pass took it. */
async function foundSince(db: AppDb, report: { id: string; shopId: string }): Promise<boolean> {
  const [row] = await db
    .select({ foundAt: incidentReports.missingFoundAt })
    .from(incidentReports)
    .where(and(eq(incidentReports.id, report.id), eq(incidentReports.shopId, report.shopId)))
    .limit(1);
  return row?.foundAt != null;
}

/**
 * **Write down how this owner's alarm went**, the moment it
 * did: sent moves them from attempting to reached; a failure the provider
 * reported takes them out, so the all-clear never goes to an owner known not
 * to have been told. A write that fails here leaves them attempting, which
 * the all-clear treats as told.
 *
 * Then, if the diver is already found, the all-clear runs: it sends to every
 * owner still owed one, this one included, or, if another run holds it, that
 * run looks again before it lets go (`sendMissingDiverAllClear`). Either way
 * an owner who saw the alarm is never left without the all-clear because the
 * two crossed.
 */
async function recordOutcome(
  db: AppDb,
  report: { id: string; shopId: string },
  personId: string,
  sent: boolean,
  send: { origin: string; provider?: NotificationProvider; smsProvider?: SmsProvider },
): Promise<void> {
  try {
    await recordAlarmOutcome(db, report, personId, sent);
  } catch (error) {
    // Left attempting, so the all-clear still counts them told. Loud: the
    // record of who heard the alarm is short of the truth.
    log("incident.missing_diver_alert_unrecorded", "error", { reportId: report.id, personId });
    throw error;
  }
  // Does nothing until the diver is found, which it reads after the outcome is committed.
  await sendMissingDiverAllClear(db, {
    shopId: report.shopId,
    reportId: report.id,
    origin: send.origin,
    provider: send.provider,
    smsProvider: send.smsProvider,
  });
}

/** When the alert was first asked for: the raise from the roll call, or else the filing. */
function alertStartedAt(report: { filedAt: Date | null; raisedAt: Date | null }): Date | null {
  return report.raisedAt ?? report.filedAt;
}

type AlertTimes = { filedAt: Date | null; raisedAt: Date | null; occurredAt: Date | null };

/** A diver who may be missing now: a recent raise or filing of a recent incident. */
function missingNow(report: AlertTimes): boolean {
  const startedAt = alertStartedAt(report);
  if (!startedAt || !report.occurredAt) return false;
  return startedAt.getTime() - report.occurredAt.getTime() <= MISSING_DIVER_PUSH_STALE_MS;
}

function withinPushWindow(report: AlertTimes, now: Date): boolean {
  const startedAt = alertStartedAt(report);
  if (!startedAt || !missingNow(report)) return false;
  return now.getTime() - startedAt.getTime() <= MISSING_DIVER_PUSH_WINDOW_MS;
}

export type MissingDiverAllClearOutcome = "sent" | "partial" | "skipped";

/**
 * **One quiet all-clear per owner**: when a missing diver is marked found, each owner the alarm
 * reached gets one email saying the diver reported missing on this departure
 * was found, and when, and how many are still reported missing on it (a
 * count, never a name). No push: the boat's followers are the ones who found them.
 * The owners texted the alarm get it by text too (H-20261220-text-owners-missing-diver).
 *
 * **Who is owed one** (H-20261016-missing-diver-report-alerts): the owners
 * the alarm reached (`alarm_reached_at`) and any whose send
 * never reported back (`alarm_attempting_at`, the process
 * died mid-send), never one whose send is known to have failed, and never
 * the owner list as it stands at Found. Of those, only people the shop still
 * lets it reach are sent to (`reachedLogins`). An alarm that reached nobody
 * has no all-clear.
 *
 * **At most one per owner, and retried until each has theirs.** One run at a
 * time under a lease (`missing_all_clear_lease_until`); each sent email stamps
 * its owner's `all_clear_sent_at`, which every later run
 * skips. A second Found tap and the hourly pass call this again, so an owner
 * whose all-clear failed gets it later. Letting go of the lease, a run looks
 * once more for an owner who joined the set meanwhile (an alarm that went out
 * as the diver was found) and takes the lease back if there is one.
 * `missing_all_clear_sent_at` is set only while nobody is owed one, and
 * cleared when somebody is again, so the report never reads "sent" over an
 * owner who heard nothing. A failed send is logged as an error. Never for a
 * rehearsal or a demo shop, which are never alerted; a departure cancelled or
 * removed since the alarm still gets it.
 */
export async function sendMissingDiverAllClear(
  db: AppDb,
  input: {
    shopId: string;
    reportId: string;
    now?: Date;
    origin?: string | null;
    provider?: NotificationProvider;
    smsProvider?: SmsProvider;
  },
): Promise<MissingDiverAllClearOutcome> {
  const origin = input.origin === undefined ? publicAppUrl() : input.origin;
  const sms = stopListedSmsProvider(db, input.smsProvider ?? smsProviderFromEnvironment());
  let outcome: MissingDiverAllClearOutcome = "skipped";
  // Each owner one try per call: a failure waits for the next call.
  const tried = new Set<string>();
  const textTried = new Set<string>();
  for (;;) {
    const now = input.now ?? nowDate();
    const lease = leaseClaim(missingAllClearLease, now, ALL_CLEAR_LEASE_MS);
    const [report] = await db
      .update(incidentReports)
      .set({
        ...lease.set,
        missingAllClearClaimedAt: sql`coalesce(${incidentReports.missingAllClearClaimedAt}, ${now.toISOString()}::timestamptz)`,
      })
      .where(
        and(
          eq(incidentReports.id, input.reportId),
          eq(incidentReports.shopId, input.shopId),
          eq(incidentReports.kind, "missing_diver"),
          or(eq(incidentReports.status, "filed"), isNotNull(incidentReports.missingAlertRaisedAt)),
          isNotNull(incidentReports.missingFoundAt),
          isNull(incidentReports.deletedAt),
          leaseFree(missingAllClearLease, now),
        ),
      )
      .returning({ id: incidentReports.id, shopId: incidentReports.shopId });
    if (!report) return outcome;
    let owed: string[] = [];
    try {
      const owedTexts = (await textedAndNotCleared(db, report)).filter((id) => !textTried.has(id));
      for (const personId of owedTexts) textTried.add(personId);
      const found = owedTexts.length > 0 ? await allClearContext(db, report) : null;
      if (found) {
        const words = {
          shopName: found.context.shopName,
          title: notificationTripTitle(found.context.tripTitle),
          stillMissing: await stillReportedMissing(db, found.report),
        };
        await textOwnersOnce({
          owners: await reachedLogins(db, report.shopId, owedTexts),
          sms,
          claim: (personId) => claimAllClearText(db, report, personId),
          body: (locale) =>
            missingDiverAllClearText(recipientLocale(locale, found.context.defaultLocale), words),
        });
      }
      owed = await owedAllClear(db, report);
      const pending = owed.filter((personId) => !tried.has(personId));
      if (pending.length > 0) {
        for (const personId of pending) tried.add(personId);
        const sent = await sendAllClearTo(db, {
          report,
          personIds: pending,
          origin,
          provider: input.provider,
        });
        if (sent === null) return "skipped";
        owed = await owedAllClear(db, report);
      }
      // A call that tried nobody leaves the report as it reads.
      if (tried.size > 0) {
        outcome = owed.length === 0 ? "sent" : "partial";
        await db
          .update(incidentReports)
          .set({ missingAllClearSentAt: owed.length === 0 ? nowDate() : null })
          .where(and(eq(incidentReports.id, report.id), eq(incidentReports.shopId, report.shopId)));
      }
    } finally {
      await db
        .update(incidentReports)
        .set(leaseCleared(missingAllClearLease))
        .where(
          and(eq(incidentReports.id, report.id), leaseHeldBy(missingAllClearLease, lease.token)),
        );
    }
    // Let go, then look once more: an owner who joined the set while this run
    // held the lease found it taken and left them to this run.
    const after = await owedAllClear(db, report);
    const afterTexts = await textedAndNotCleared(db, report);
    if (
      !after.some((personId) => !tried.has(personId)) &&
      !afterTexts.some((personId) => !textTried.has(personId))
    ) {
      return outcome;
    }
  }
}

/**
 * The owners still owed this report's all-clear, among those the shop still
 * lets it reach: reached or attempting, minus those already sent theirs.
 */
async function owedAllClear(db: AppDb, report: { id: string; shopId: string }): Promise<string[]> {
  const owed = await toldAndNotCleared(db, report);
  if (owed.length === 0) return [];
  const reachable = new Set(
    (await reachedLogins(db, report.shopId, owed)).map((login) => login.personId),
  );
  if (reachable.size < owed.length) {
    // A login the shop turned off, or a person it removed: left out on purpose.
    log("incident.missing_diver_all_clear_revoked", "warn", {
      reportId: report.id,
      revoked: owed.length - reachable.size,
    });
  }
  return owed.filter((personId) => reachable.has(personId));
}

/**
 * The all-clear's emails to these people, each re-read from their login at
 * send time and only within this shop; each one sent is written into
 * `incident_alert_recipients` at once. Null when the departure is one
 * that never alerts, or nothing can be linked.
 */
async function sendAllClearTo(
  db: AppDb,
  input: {
    report: { id: string; shopId: string };
    personIds: readonly string[];
    origin: string | null;
    provider?: NotificationProvider;
  },
): Promise<{ sent: number; failed: number } | null> {
  const found = await allClearContext(db, input.report);
  if (!found || !input.origin) {
    if (found && !input.origin) log("incident.missing_diver_all_clear_no_origin", "error", {});
    return null;
  }
  const { report, context } = found;
  const recipients = await reachedLogins(db, report.shopId, [...new Set(input.personIds)]);
  const stillMissing = await stillReportedMissing(db, report);
  const reportPath = shopPath(context.slug, "trips", report.tripId, "incidents", report.id);
  let sent = 0;
  let failed = 0;
  for (const recipient of recipients) {
    const delivery = await sendNotification(
      db,
      {
        kind: "incident_missing_diver_found",
        shopId: report.shopId,
        personId: recipient.personId,
        tripId: report.tripId,
        incidentReportId: report.id,
        to: recipient.email,
        locale: recipientLocale(recipient.locale, context.defaultLocale),
        recipientName: recipient.fullName,
        shopName: context.shopName,
        tripTitle: notificationTripTitle(context.tripTitle),
        foundAt: report.foundAt,
        stillMissing,
        timezone: context.timezone,
        reportUrl: `${input.origin}${reportPath}`,
      },
      input.provider,
    ).catch(() => ({ status: "failed" as const }));
    if (delivery.status === "sent") {
      sent += 1;
      await recordAllClearSent(db, report, recipient.personId);
    } else {
      failed += 1;
    }
  }
  // Ids and counts only. A failed all-clear is an error, never a quiet line.
  log("incident.missing_diver_all_clear", failed > 0 ? "error" : "info", {
    reportId: report.id,
    sent,
    failed,
  });
  return { sent, failed };
}

async function allClearContext(db: AppDb, target: { id: string; shopId: string }) {
  const [report] = await db
    .select({
      id: incidentReports.id,
      shopId: incidentReports.shopId,
      tripId: incidentReports.tripId,
      foundAt: incidentReports.missingFoundAt,
    })
    .from(incidentReports)
    .where(and(eq(incidentReports.id, target.id), eq(incidentReports.shopId, target.shopId)))
    .limit(1);
  if (!report?.foundAt) return null;
  const [context] = await db
    .select({
      tripTitle: tripsWithDeleted.title,
      slug: shops.slug,
      shopName: shops.name,
      defaultLocale: shops.defaultLocale,
      timezone: shops.timezone,
    })
    .from(includingDeleted(tripsWithDeleted))
    .innerJoin(shops, eq(shops.id, tripsWithDeleted.shopId))
    .where(
      and(
        eq(tripsWithDeleted.id, report.tripId),
        eq(tripsWithDeleted.shopId, report.shopId),
        notRehearsal(tripsWithDeleted),
        eq(shops.isDemo, false),
      ),
    )
    .limit(1);
  return context ? { report: { ...report, foundAt: report.foundAt }, context } : null;
}

/**
 * The login of each person the alarm reached that the shop still lets it
 * reach, this shop's only: an active login on a
 * person neither removed nor erased. Not filtered by role: an owner demoted
 * since, still active, saw the alarm and is owed the all-clear. A login the
 * shop turned off, or a person it removed, gets nothing.
 */
async function reachedLogins(db: AppDb, shopId: string, personIds: readonly string[]) {
  if (personIds.length === 0) return [];
  return db
    .select({
      personId: people.id,
      fullName: people.fullName,
      email: userAccounts.email,
      locale: people.locale,
      phone: people.phone,
    })
    .from(people)
    .innerJoin(userAccounts, eq(userAccounts.personId, people.id))
    .where(
      and(
        eq(people.shopId, shopId),
        inArray(people.id, [...personIds]),
        isNull(people.anonymizedAt),
        eq(userAccounts.status, "active"),
      ),
    );
}

/** Other alerted reports on the departure whose person is not found yet: a count for the all-clear. */
async function stillReportedMissing(
  db: AppDb,
  report: { id: string; shopId: string; tripId: string },
): Promise<number> {
  const rows = await db
    .select({ id: incidentReports.id })
    .from(incidentReports)
    .where(
      and(
        eq(incidentReports.shopId, report.shopId),
        eq(incidentReports.tripId, report.tripId),
        ne(incidentReports.id, report.id),
        alertStands,
      ),
    );
  return rows.length;
}
