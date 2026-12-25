import { describe, expect, it } from "vitest";
import {
  OFFLINE_EVENT_SKEW_MS,
  offlineEventInstant,
  offlineEventOutOfBounds,
  offlineStoredInstant,
} from "./offline-events";

const occurredAt = new Date("2026-07-18T14:00:00Z");
const at = (ms: number) => new Date(occurredAt.getTime() + ms);

describe("offlineEventOutOfBounds", () => {
  const event = { clientEventId: "tap-1", offlineSnapshotSavedAt: at(-60_000), occurredAt };

  it("accepts a tap made on a copy saved before it", () => {
    expect(offlineEventOutOfBounds(event)).toBe(false);
  });

  it("allows a clock corrected by five minutes in between, and no more", () => {
    expect(OFFLINE_EVENT_SKEW_MS).toBe(300_000);
    expect(offlineEventOutOfBounds({ ...event, offlineSnapshotSavedAt: at(300_000) })).toBe(false);
    expect(offlineEventOutOfBounds({ ...event, offlineSnapshotSavedAt: at(300_001) })).toBe(true);
  });

  it("refuses a tap that could be recorded twice, or names no copy", () => {
    expect(offlineEventOutOfBounds({ ...event, clientEventId: undefined })).toBe(true);
    expect(offlineEventOutOfBounds({ ...event, clientEventId: "" })).toBe(true);
    expect(offlineEventOutOfBounds({ ...event, offlineSnapshotSavedAt: undefined })).toBe(true);
  });
});

describe("the instant an offline tap is stored under", () => {
  const now = at(0);

  it("is the device's reading, or the sync when that reading is later or missing", () => {
    expect(offlineEventInstant(at(-1), now)).toEqual(at(-1));
    expect(offlineEventInstant(at(1), now)).toEqual(now);
    expect(offlineEventInstant(undefined, now)).toEqual(now);
  });

  it("is the first one the server stored once it has one", () => {
    const read = occurredAt.toISOString();
    const stored = at(-1).toISOString();
    expect(offlineStoredInstant({ occurredAt: read, storedOccurredAt: stored })).toBe(stored);
    expect(offlineStoredInstant({ occurredAt: read })).toBe(read);
  });
});
