import { describe, expect, it, vi } from "vitest";
import type { NotificationDelivery } from "@/lib/messages/notifications";
import { inHandOrRefusedForGood, sendUnderClaim } from "./claimed-send";

const SENT: NotificationDelivery = { status: "sent", providerMessageId: "m-1" };
const REFUSED: NotificationDelivery = { status: "failed", retryable: false };

const run = async (
  deliveries: NotificationDelivery[],
  thrown?: Error,
  keepsClaim?: typeof inHandOrRefusedForGood,
) => {
  const release = vi.fn(async () => {});
  const work = sendUnderClaim(
    release,
    async (noteDelivery) => {
      for (const delivery of deliveries) noteDelivery(delivery);
      if (thrown) throw thrown;
      return "done";
    },
    keepsClaim,
  );
  if (thrown) await expect(work).rejects.toBe(thrown);
  else expect(await work).toBe("done");
  return release.mock.calls.length;
};

describe("sendUnderClaim", () => {
  it("keeps the claim once anything has gone, is queued, or was held on purpose", async () => {
    expect(await run([SENT])).toBe(0);
    expect(await run([SENT, REFUSED])).toBe(0);
    expect(await run([{ status: "failed", retryable: true, retryQueued: true }])).toBe(0);
    expect(await run([{ status: "withheld", reason: "demo_shop" }])).toBe(0);
  });

  it("gives the claim back when nothing went and nobody else will send it", async () => {
    expect(await run([REFUSED, REFUSED])).toBe(1);
    expect(await run([{ status: "not_configured" }])).toBe(1);
    expect(await run([{ status: "failed", retryable: true, retryQueued: false }])).toBe(1);
    expect(await run([])).toBe(1);
  });

  it("keeps the claim on a refusal for good when asked to, and still gives back a failure that may pass", async () => {
    const released = (delivery: NotificationDelivery) =>
      run([delivery], undefined, inHandOrRefusedForGood);
    expect(await released(REFUSED)).toBe(0);
    expect(await released(SENT)).toBe(0);
    expect(await released({ status: "withheld", reason: "demo_shop" })).toBe(0);
    expect(await released({ status: "failed", retryable: true })).toBe(1);
    expect(await released({ status: "failed" })).toBe(1);
    expect(await released({ status: "not_configured" })).toBe(1);
  });

  it("decides the same way when the work throws, and passes the failure on", async () => {
    expect(await run([], new Error("lost the database"))).toBe(1);
    expect(await run([SENT], new Error("lost the database"))).toBe(0);
  });
});
