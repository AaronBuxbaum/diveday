import { eq, isNull, lte, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import {
  bookings,
  incidentReports,
  notificationSendQueue,
  platformBackupProgress,
  shopBackupDeliveryClaims,
} from "@/db/schema";
import { anyOf } from "./conditions";

export type Lease<Columns> = {
  until: PgColumn;
  token: PgColumn;
  columns: (until: Date | null, token: string | null) => Columns;
};

export function leaseLapsed(lease: Lease<unknown>, now: Date): SQL {
  return lte(lease.until, now);
}

export function leaseFree(lease: Lease<unknown>, now: Date): SQL {
  return anyOf(isNull(lease.until), leaseLapsed(lease, now));
}

export function leaseHeldBy(lease: Lease<unknown>, token: string): SQL {
  return eq(lease.token, token);
}

export function leaseClaim<Columns>(
  lease: Lease<Columns>,
  now: Date,
  lengthMs: number,
  token: string = crypto.randomUUID(),
): { token: string; set: Columns } {
  return { token, set: lease.columns(new Date(now.getTime() + lengthMs), token) };
}

export function leaseCleared<Columns>(lease: Lease<Columns>): Columns {
  return lease.columns(null, null);
}

export const flySafeCorrectionLease = {
  until: bookings.flySafeCorrectionLeaseUntil,
  token: bookings.flySafeCorrectionLeaseId,
  columns: (until: Date | null, token: string | null) => ({
    flySafeCorrectionLeaseUntil: until,
    flySafeCorrectionLeaseId: token,
  }),
};

export const notificationQueueLease = {
  until: notificationSendQueue.lockedUntil,
  token: notificationSendQueue.lockToken,
  columns: (until: Date | null, token: string | null) => ({
    lockedUntil: until,
    lockToken: token,
  }),
};

export const platformBackupLease = {
  until: platformBackupProgress.leaseUntil,
  token: platformBackupProgress.leaseToken,
  columns: (until: Date | null, token: string | null) => ({
    leaseUntil: until,
    leaseToken: token,
  }),
};

export const shopBackupDeliveryLease = {
  until: shopBackupDeliveryClaims.leaseUntil,
  token: shopBackupDeliveryClaims.leaseToken,
  columns: (until: Date | null, token: string | null) => ({
    leaseUntil: until,
    leaseToken: token,
  }),
};

export const missingAlertLease = {
  until: incidentReports.missingAlertLeaseUntil,
  token: incidentReports.missingAlertLeaseToken,
  columns: (until: Date | null, token: string | null) => ({
    missingAlertLeaseUntil: until,
    missingAlertLeaseToken: token,
  }),
};

export const missingAllClearLease = {
  until: incidentReports.missingAllClearLeaseUntil,
  token: incidentReports.missingAllClearLeaseToken,
  columns: (until: Date | null, token: string | null) => ({
    missingAllClearLeaseUntil: until,
    missingAllClearLeaseToken: token,
  }),
};
