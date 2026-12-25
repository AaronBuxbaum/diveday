import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { leaseClaim, missingAlertLease, missingAllClearLease } from "@/db/platform/lease";
import { raiseMissingDiverAlert } from "@/db/safety/missing-diver-report";
import { incidentReports } from "@/db/schema";
import type { NotificationProvider } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  alertLeasesOf,
  alertRecipientsOf,
  writeAlertFact,
} from "@/test/substrate-fixtures/db/alert-recipients-test-fixtures";
import {
  missingSeat,
  recorder,
  stateOf,
} from "@/test/substrate-fixtures/db/missing-diver-test-fixtures";
import {
  MISSING_DIVER_LEASE_MS,
  sendMissingDiverAlerts,
  sendMissingDiverAllClear,
} from "./missing-diver-alerts";

const ctx = fileScopedShopContext();

async function untold() {
  const { db, f, input } = await missingSeat(ctx.db, ctx.shop.id);
  const raised = await raiseMissingDiverAlert(db, {
    ...input,
    actorPersonId: f.crew.id,
    provider: recorder("failed").provider,
  });
  if (!raised.ok || !raised.reportId) throw new Error("raise refused");
  return { db, f, reportId: raised.reportId };
}

/** Another pass takes the lease while this one's email is in flight, as after an overrun. */
describe("a pass whose lease another pass took", () => {
  it.each(["sent", "failed"] as const)(
    "leaves the other's alarm lease alone when its email %s",
    async (status) => {
      const { db, reportId } = await untold();
      const provider: NotificationProvider = {
        async send(notification) {
          await db
            .update(incidentReports)
            .set(leaseClaim(missingAlertLease, nowDate(), MISSING_DIVER_LEASE_MS).set)
            .where(eq(incidentReports.id, reportId));
          return recorder(status).provider.send(notification);
        },
      };
      await sendMissingDiverAlerts(db, { provider });
      expect((await alertLeasesOf(db, reportId)).alarm).toBe(true);
      expect((await stateOf(db, reportId)).sentAt).toBeNull();
    },
  );

  it("leaves the other's all-clear lease alone", async () => {
    const { db, f, reportId } = await untold();
    await writeAlertFact(db, reportId, "reached", f.owner.id);
    await db
      .update(incidentReports)
      .set({ missingFoundAt: nowDate(), missingFoundByPersonId: f.crew.id })
      .where(eq(incidentReports.id, reportId));
    const provider: NotificationProvider = {
      async send(notification) {
        await db
          .update(incidentReports)
          .set(leaseClaim(missingAllClearLease, nowDate(), MISSING_DIVER_LEASE_MS).set)
          .where(eq(incidentReports.id, reportId));
        return recorder().provider.send(notification);
      },
    };
    await sendMissingDiverAllClear(db, { shopId: ctx.shop.id, reportId, provider });
    expect((await alertLeasesOf(db, reportId)).allClear).toBe(true);
  });

  it("lets go of the alarm once every owner is told", async () => {
    const { db, reportId } = await untold();
    await sendMissingDiverAlerts(db, { provider: recorder().provider });
    expect((await alertLeasesOf(db, reportId)).alarm).toBe(false);
    expect((await stateOf(db, reportId)).sentAt).toBeInstanceOf(Date);
  });
});

describe("Found while an owner's alarm is in flight", () => {
  it("sends that owner the all-clear from the pass that alarmed them, and alarms nobody else", async () => {
    const { db, f, reportId } = await untold();
    const kinds: string[] = [];
    const provider: NotificationProvider = {
      async send(notification) {
        kinds.push(notification.kind);
        await db
          .update(incidentReports)
          .set({ missingFoundAt: nowDate(), missingFoundByPersonId: f.crew.id })
          .where(eq(incidentReports.id, reportId));
        return { status: "sent", providerMessageId: "msg" };
      },
    };
    await sendMissingDiverAlerts(db, { provider });
    expect(kinds).toEqual(["incident_missing_diver", "incident_missing_diver_found"]);
    const { reached, allClearSent } = await alertRecipientsOf(db, reportId);
    expect(reached).toHaveLength(1);
    expect(allClearSent).toEqual(reached);
  });
});
