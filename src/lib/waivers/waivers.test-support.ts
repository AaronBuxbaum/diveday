import type { WaiverRecord } from "@/db/schema";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "./medical";

export const clear = emptyMedicalAnswers(RSTC_QUESTIONNAIRE);

export const SIGN_NOW = new Date("2026-07-18T12:00:00.000Z");

export function completedWaiver(overrides: Partial<WaiverRecord> = {}): WaiverRecord {
  const signedAt = new Date(SIGN_NOW.getTime() - 60_000);
  return {
    id: "record-1",
    bookingId: "booking-1",
    personId: "person-1",
    status: "completed",
    templateVersion: 1,
    templateGeneration: 1,
    signedAt,
    completedAt: signedAt,
    supersededAt: null,
    expiresAt: new Date(SIGN_NOW.getTime() - 30_000),
    createdAt: new Date(SIGN_NOW.getTime() - 120_000),
    ...overrides,
  } as WaiverRecord;
}
