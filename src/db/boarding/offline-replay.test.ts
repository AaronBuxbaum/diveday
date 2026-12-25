import { afterEach, describe, expect, it, vi } from "vitest";
import { answeringReplayAsDuplicate, CLIENT_EVENT_CONFLICT, replayVerdict } from "./offline-replay";

const INDEX = "roll_call_events_shop_client_event_unique";
const collision = (constraint: string = INDEX) =>
  new Error("insert failed", { cause: Object.assign(new Error(), { code: "23505", constraint }) });

type Replay = Parameters<typeof answeringReplayAsDuplicate>[1];
const answer = (error: Error, over: Partial<Replay> = {}) =>
  answeringReplayAsDuplicate(() => Promise.reject(error), {
    indexName: INDEX,
    clientEventId: "tap",
    source: "offline",
    subject: "seat:trip/diver",
    stored: async () => ({ id: "first copy", subject: "seat:trip/diver" }),
    ...over,
  });

const warned = () => vi.spyOn(console, "warn").mockImplementation(() => {});
afterEach(() => vi.restoreAllMocks());

describe("an offline mark that collides with its own first copy", () => {
  it("is answered as a duplicate of that copy", async () => {
    const warn = warned();
    expect(await answer(collision())).toEqual({ ok: true, eventId: "first copy", duplicate: true });
    expect(warn).not.toHaveBeenCalled();
  });

  it("is refused, and logged, when that copy is about somebody else", async () => {
    const warn = warned();
    const stored = async () => ({ id: "first copy", subject: "seat:trip/another" });
    expect(await answer(collision(), { stored })).toEqual({
      ok: false,
      reason: CLIENT_EVENT_CONFLICT,
    });
    expect(warn.mock.calls.flat().join()).toContain("offline_sync.client_event_conflict");
  });

  it.each([
    ["a live mark", collision(), { source: "live" as const }],
    ["a mark with no id", collision(), { clientEventId: undefined }],
    ["a collision on another index", collision("bookings_pkey"), {}],
    ["any other error", new Error("connection lost"), {}],
    ["a copy that cannot be read back", collision(), { stored: async () => undefined }],
  ])("throws %s as it was", async (_name, error, over) => {
    await expect(answer(error, over)).rejects.toBe(error);
  });
});

it("hands back what was written when nothing collides", async () => {
  const written = { ok: true, eventId: "new" };
  expect(
    await answeringReplayAsDuplicate(async () => written, {
      indexName: INDEX,
      clientEventId: "tap",
      source: "offline",
      subject: "x",
      stored: async () => undefined,
    }),
  ).toBe(written);
  expect(replayVerdict({ id: "a", subject: "x" }, "x", "t")).toMatchObject({ duplicate: true });
});
