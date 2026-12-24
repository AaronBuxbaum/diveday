import { and, eq } from "drizzle-orm";
import { MISSING_DIVER_LEASE_MS } from "@/db/boarding/missing-diver-alerts";
import type { AppDb } from "@/db/client";
import { leaseClaim, missingAlertLease, missingAllClearLease } from "@/db/platform/lease";
import { incidentAlertRecipients, incidentReports } from "@/db/schema/index";
import { nowMs } from "@/lib/time/clock";

const COLUMN = {
  attempting: "alarmAttemptingAt",
  reached: "alarmReachedAt",
  texted: "alarmTextClaimedAt",
  allClearSent: "allClearSentAt",
  allClearTexted: "allClearTextClaimedAt",
} as const;

export type AlertFact = keyof typeof COLUMN;

/** Who a missing-diver report's alarm and all-clear went to, each list in the order it was written. */
export async function alertRecipientsOf(
  db: AppDb,
  reportId: string,
): Promise<Record<AlertFact, string[]>> {
  const rows = await db
    .select()
    .from(incidentAlertRecipients)
    .where(eq(incidentAlertRecipients.reportId, reportId));
  const holding = (fact: AlertFact) =>
    rows
      .flatMap((row) => {
        const at = row[COLUMN[fact]];
        return at ? [{ personId: row.personId, at: at.getTime() }] : [];
      })
      .toSorted((a, b) => a.at - b.at)
      .map((row) => row.personId);
  return {
    attempting: holding("attempting"),
    reached: holding("reached"),
    texted: holding("texted"),
    allClearSent: holding("allClearSent"),
    allClearTexted: holding("allClearTexted"),
  };
}

/** Writes one fact about one person straight into the store, as a pass that died here left it. */
export async function writeAlertFact(
  db: AppDb,
  reportId: string,
  fact: AlertFact,
  personId: string,
): Promise<void> {
  const [report] = await db
    .select({ shopId: incidentReports.shopId })
    .from(incidentReports)
    .where(eq(incidentReports.id, reportId));
  if (!report) throw new Error("report missing");
  const earlier = (await alertRecipientsOf(db, reportId))[fact].length;
  const set = { [COLUMN[fact]]: new Date(nowMs() + earlier * 1000) };
  const updated = await db
    .update(incidentAlertRecipients)
    .set(set)
    .where(
      and(
        eq(incidentAlertRecipients.reportId, reportId),
        eq(incidentAlertRecipients.personId, personId),
      ),
    )
    .returning({ personId: incidentAlertRecipients.personId });
  if (updated.length > 0) return;
  await db
    .insert(incidentAlertRecipients)
    .values({ shopId: report.shopId, reportId, personId, ...set });
}

/** A pass that took the report at `at` and died before it sent anything. */
export async function crashedAlarmPass(db: AppDb, reportId: string, at: Date): Promise<void> {
  await db
    .update(incidentReports)
    .set(leaseClaim(missingAlertLease, at, MISSING_DIVER_LEASE_MS).set)
    .where(eq(incidentReports.id, reportId));
}

/** An all-clear run that took the report at `at` and died. */
export async function crashedAllClearRun(db: AppDb, reportId: string, at: Date): Promise<void> {
  await db
    .update(incidentReports)
    .set(leaseClaim(missingAllClearLease, at, 10 * 60 * 1000).set)
    .where(eq(incidentReports.id, reportId));
}

/** Whether a pass holds the alarm, and whether a run holds the all-clear. */
export async function alertLeasesOf(db: AppDb, reportId: string) {
  const [row] = await db
    .select({
      alarm: incidentReports.missingAlertLeaseToken,
      clear: incidentReports.missingAllClearLeaseToken,
    })
    .from(incidentReports)
    .where(eq(incidentReports.id, reportId));
  if (!row) throw new Error("report missing");
  return { alarm: row.alarm !== null, allClear: row.clear !== null };
}
