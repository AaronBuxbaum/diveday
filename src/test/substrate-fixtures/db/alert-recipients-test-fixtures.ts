import { eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { incidentReports } from "@/db/schema/index";

const COLUMN = {
  attempting: "missingAlertAttemptingPersonIds",
  reached: "missingAlertReachedPersonIds",
  texted: "missingAlertTextedPersonIds",
  allClearSent: "missingAllClearSentPersonIds",
  allClearTexted: "missingAllClearTextedPersonIds",
} as const;

export type AlertFact = keyof typeof COLUMN;

/** Who a missing-diver report's alarm and all-clear went to, each list in the order it was written. */
export async function alertRecipientsOf(
  db: AppDb,
  reportId: string,
): Promise<Record<AlertFact, string[]>> {
  const [row] = await db
    .select({
      attempting: incidentReports.missingAlertAttemptingPersonIds,
      reached: incidentReports.missingAlertReachedPersonIds,
      texted: incidentReports.missingAlertTextedPersonIds,
      allClearSent: incidentReports.missingAllClearSentPersonIds,
      allClearTexted: incidentReports.missingAllClearTextedPersonIds,
    })
    .from(incidentReports)
    .where(eq(incidentReports.id, reportId));
  if (!row) throw new Error("report missing");
  return row;
}

/** Writes one fact about one person straight into the store, as a pass that died here left it. */
export async function writeAlertFact(
  db: AppDb,
  reportId: string,
  fact: AlertFact,
  personId: string,
): Promise<void> {
  const before = await alertRecipientsOf(db, reportId);
  await db
    .update(incidentReports)
    .set({ [COLUMN[fact]]: [...before[fact], personId] })
    .where(eq(incidentReports.id, reportId));
}

/** A pass that took the report at `at` and died before it sent anything. */
export async function crashedAlarmPass(db: AppDb, reportId: string, at: Date): Promise<void> {
  await db
    .update(incidentReports)
    .set({ missingAlertedAt: at })
    .where(eq(incidentReports.id, reportId));
}

/** An all-clear run that took the report at `at` and died. */
export async function crashedAllClearRun(db: AppDb, reportId: string, at: Date): Promise<void> {
  await db
    .update(incidentReports)
    .set({ missingAllClearLeasedAt: at })
    .where(eq(incidentReports.id, reportId));
}

/** Whether a pass holds the alarm, and whether a run holds the all-clear. */
export async function alertLeasesOf(db: AppDb, reportId: string) {
  const [row] = await db
    .select({
      alarm: incidentReports.missingAlertedAt,
      clear: incidentReports.missingAllClearLeasedAt,
    })
    .from(incidentReports)
    .where(eq(incidentReports.id, reportId));
  if (!row) throw new Error("report missing");
  return { alarm: row.alarm !== null, allClear: row.clear !== null };
}
