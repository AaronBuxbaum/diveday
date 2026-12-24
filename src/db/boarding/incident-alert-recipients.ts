import { and, eq, isNotNull, isNull, or, type SQL } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { allOf } from "@/db/platform/conditions";
import { incidentAlertRecipients as recipients } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";

type Report = { id: string; shopId: string };
type Facts = Partial<
  Pick<
    typeof recipients.$inferInsert,
    | "alarmAttemptingAt"
    | "alarmReachedAt"
    | "alarmTextClaimedAt"
    | "allClearSentAt"
    | "allClearTextClaimedAt"
  >
>;

async function write(
  db: AppDb,
  report: Report,
  personId: string,
  facts: Facts,
  onlyIf?: SQL,
): Promise<boolean> {
  const written = await db
    .insert(recipients)
    .values({ shopId: report.shopId, reportId: report.id, personId, ...facts })
    .onConflictDoUpdate({
      target: [recipients.reportId, recipients.personId],
      set: facts,
      setWhere: and(eq(recipients.shopId, report.shopId), onlyIf),
    })
    .returning({ personId: recipients.personId });
  return written.length > 0;
}

async function personIdsWhere(db: AppDb, report: Report, condition: SQL): Promise<string[]> {
  const rows = await db
    .select({ personId: recipients.personId })
    .from(recipients)
    .where(
      and(eq(recipients.shopId, report.shopId), eq(recipients.reportId, report.id), condition),
    );
  return rows.map((row) => row.personId);
}

/** The owners an earlier send of this report's alarm reached. */
export function alarmReached(db: AppDb, report: Report): Promise<string[]> {
  return personIdsWhere(db, report, isNotNull(recipients.alarmReachedAt));
}

/** Before an owner's alarm email: they are being told, outcome unknown until recorded. */
export async function recordAlarmAttempt(
  db: AppDb,
  report: Report,
  personId: string,
): Promise<void> {
  await write(db, report, personId, { alarmAttemptingAt: nowDate() });
}

/** Sent, or a failure the provider reported: either way no longer in flight. */
export async function recordAlarmOutcome(
  db: AppDb,
  report: Report,
  personId: string,
  sent: boolean,
): Promise<void> {
  await write(db, report, personId, {
    alarmAttemptingAt: null,
    ...(sent ? { alarmReachedAt: nowDate() } : {}),
  });
}

/** True for the one caller that may text this owner the alarm; never let go. */
export function claimAlarmText(db: AppDb, report: Report, personId: string): Promise<boolean> {
  const facts = { alarmTextClaimedAt: nowDate() };
  return write(db, report, personId, facts, isNull(recipients.alarmTextClaimedAt));
}

/** True for the one caller that may text this owner the all-clear; never let go. */
export async function claimAllClearText(
  db: AppDb,
  report: Report,
  personId: string,
): Promise<boolean> {
  // An update, not `write`: the CHECK reads an insert's own row before its conflict is seen.
  const claimed = await db
    .update(recipients)
    .set({ allClearTextClaimedAt: nowDate() })
    .where(
      and(
        eq(recipients.shopId, report.shopId),
        eq(recipients.reportId, report.id),
        eq(recipients.personId, personId),
        isNotNull(recipients.alarmTextClaimedAt),
        isNull(recipients.allClearTextClaimedAt),
      ),
    )
    .returning({ personId: recipients.personId });
  return claimed.length > 0;
}

export async function recordAllClearSent(
  db: AppDb,
  report: Report,
  personId: string,
): Promise<void> {
  await write(db, report, personId, { allClearSentAt: nowDate() });
}

/** Reached, or still in flight (a crash mid-send may have reached them), and not yet cleared. */
export function toldAndNotCleared(db: AppDb, report: Report): Promise<string[]> {
  const told = or(isNotNull(recipients.alarmReachedAt), isNotNull(recipients.alarmAttemptingAt));
  return personIdsWhere(db, report, allOf(isNull(recipients.allClearSentAt), told));
}

export function textedAndNotCleared(db: AppDb, report: Report): Promise<string[]> {
  return personIdsWhere(
    db,
    report,
    allOf(isNotNull(recipients.alarmTextClaimedAt), isNull(recipients.allClearTextClaimedAt)),
  );
}
