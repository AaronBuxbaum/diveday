import { eq } from "drizzle-orm";
import { userAccounts } from "@/db/schema";
import { noteCronOk, recordPlatformSignals } from "@/features/platform/platform-health";
import { SCHEDULED_JOBS } from "@/lib/platform/deployment-config";
import { DAY_MS } from "@/lib/time/clock";
import type { FactContext } from "./index";

export async function readThePlatformsHealth({ db, actorId, now }: FactContext): Promise<void> {
  await db
    .update(userAccounts)
    .set({ emailVerified: true, emailVerifiedAt: now })
    .where(eq(userAccounts.personId, actorId));
  const fine = { ok: true, asOf: now, count: 0, reason: null };
  const happened = (days: number) => ({
    ...fine,
    asOf: new Date(now.getTime() - days * DAY_MS),
    count: null,
  });
  await recordPlatformSignals(
    db,
    {
      last_dump: happened(2),
      restore_drill: happened(12),
      cloudwatch_alarms: { ...fine, ok: false, count: 1 },
      sentry_issues: fine,
      pending_approvals: fine,
      critical_advisories: { ok: false, asOf: null, count: null, reason: "not_connected" },
      scheduled_workflows: fine,
      infra_drift: happened(2),
    },
    now,
  );
  for (const { name } of SCHEDULED_JOBS) await noteCronOk(name, now);
}
