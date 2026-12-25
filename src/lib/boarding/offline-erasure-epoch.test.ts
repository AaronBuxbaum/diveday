import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { authSecret } from "@/lib/accounts/auth-secret";
import { deriveLabelKey, signPayload } from "@/lib/platform/signed-token";
import { signOfflineErasureEpoch, verifyOfflineErasureEpoch } from "./offline-erasure-epoch";

describe("offline manifest erasure epochs", () => {
  it("authenticates the shop, snapshot id, erasure epoch, and ordering revision", () => {
    const shopId = randomUUID();
    const tripId = randomUUID();
    const snapshotId = randomUUID();
    const token = signOfflineErasureEpoch({
      shopId,
      tripId,
      snapshotId,
      epoch: 4,
      snapshotRevision: 9,
    });

    expect(verifyOfflineErasureEpoch({ token, shopId, tripId, snapshotId })).toBe(4);
    expect(
      verifyOfflineErasureEpoch({ token, shopId: randomUUID(), tripId, snapshotId }),
    ).toBeNull();
    expect(
      verifyOfflineErasureEpoch({ token, shopId, tripId: randomUUID(), snapshotId }),
    ).toBeNull();
    expect(
      verifyOfflineErasureEpoch({ token, shopId, tripId, snapshotId: randomUUID() }),
    ).toBeNull();
    expect(
      verifyOfflineErasureEpoch({
        token: token.replace(".9.", ".10."),
        shopId,
        tripId,
        snapshotId,
      }),
    ).toBeNull();
    expect(
      verifyOfflineErasureEpoch({ token: `${token.slice(0, -1)}x`, shopId, tripId, snapshotId }),
    ).toBeNull();
  });

  it("rejects editable timestamps and malformed epochs as authority", () => {
    const shopId = randomUUID();
    const tripId = randomUUID();
    const snapshotId = randomUUID();
    const token = signOfflineErasureEpoch({
      shopId,
      tripId,
      snapshotId,
      epoch: 0,
      snapshotRevision: 1,
    });

    expect(
      verifyOfflineErasureEpoch({
        token: "99999999999999999999.1.fake",
        shopId,
        tripId,
        snapshotId,
      }),
    ).toBeNull();
    expect(verifyOfflineErasureEpoch({ token: "0.1.fake", shopId, tripId, snapshotId })).toBeNull();
    expect(verifyOfflineErasureEpoch({ token: "0.0.fake", shopId, tripId, snapshotId })).toBeNull();
    for (const missing of [undefined, null, "", "0.1", `${token}.x`])
      expect(verifyOfflineErasureEpoch({ token: missing, shopId, tripId, snapshotId })).toBeNull();
    // No timestamp enters the verifier; a client cannot turn a stale signed
    // epoch into a current one by editing snapshotSavedAt or occurredAt.
    expect(verifyOfflineErasureEpoch({ token, shopId, tripId, snapshotId })).toBe(0);
  });

  const scope = () => ({ shopId: randomUUID(), tripId: randomUUID(), snapshotId: randomUUID() });

  it("refuses a properly signed token whose numbers were rewritten, or a copy with no real id", () => {
    const ids = scope();
    const token = signOfflineErasureEpoch({ ...ids, epoch: 4, snapshotRevision: 9 });
    expect(verifyOfflineErasureEpoch({ ...ids, token })).toBe(4);
    const signed = token.slice("4.9.".length);
    for (const numbers of ["04.9", "4.09", "4.0x9", "+4.9", "4.9 ", " 4.9", "4.", ".9"])
      expect(verifyOfflineErasureEpoch({ ...ids, token: `${numbers}.${signed}` })).toBeNull();
    expect(verifyOfflineErasureEpoch({ ...ids, token: `${token}.` })).toBeNull();
    expect(verifyOfflineErasureEpoch({ ...ids, token: "4.9." })).toBeNull();

    for (const snapshotId of ["copy-1", `x${ids.snapshotId}`, `${ids.snapshotId}x`]) {
      const named = { ...ids, snapshotId };
      const forNamed = signOfflineErasureEpoch({ ...named, epoch: 4, snapshotRevision: 9 });
      expect(verifyOfflineErasureEpoch({ ...named, token: forNamed })).toBeNull();
    }
    expect(verifyOfflineErasureEpoch({ ...ids, snapshotId: null, token })).toBeNull();
  });

  it("refuses a signature over numbers no copy is ever issued with", () => {
    if (!authSecret) throw new Error("the test environment signs with a secret");
    const key = deriveLabelKey(authSecret, "diveday-offline-manifest-erasure-epoch-v1");
    const ids = scope();
    const signed = (epoch: number, revision: number | null) =>
      `${epoch}.${revision}.${signPayload(
        key,
        JSON.stringify([ids.shopId, ids.tripId, ids.snapshotId, epoch, revision]),
      )}`;
    expect(verifyOfflineErasureEpoch({ ...ids, token: signed(0, 1) })).toBe(0);
    const past = Number.MAX_SAFE_INTEGER + 1;
    for (const token of [
      signed(0, 0),
      signed(-1, 1),
      signed(past, 1),
      signed(0, past),
      signed(0, null),
    ])
      expect(verifyOfflineErasureEpoch({ ...ids, token })).toBeNull();
  });

  it("carries the largest whole numbers there are", () => {
    const ids = scope();
    const largest = Number.MAX_SAFE_INTEGER;
    const token = signOfflineErasureEpoch({ ...ids, epoch: largest, snapshotRevision: largest });
    expect(verifyOfflineErasureEpoch({ ...ids, token })).toBe(largest);
    const signed = token.split(".")[2];
    const past = `${largest + 1}`;
    expect(verifyOfflineErasureEpoch({ ...ids, token: `${past}.${largest}.${signed}` })).toBeNull();
  });

  it.each([
    ["a negative epoch", { epoch: -1, snapshotRevision: 1 }, /erasure epoch/],
    ["a fractional epoch", { epoch: 1.5, snapshotRevision: 1 }, /erasure epoch/],
    ["a revision of zero", { epoch: 0, snapshotRevision: 0 }, /snapshot revision/],
    ["a fractional revision", { epoch: 0, snapshotRevision: 1.5 }, /snapshot revision/],
  ])("refuses to sign %s", (_what, numbers, message) => {
    expect(() => signOfflineErasureEpoch({ ...scope(), ...numbers })).toThrow(message);
  });

  it("refuses to sign without the server's secret", async () => {
    vi.resetModules();
    vi.doMock("@/lib/accounts/auth-secret", () => ({ authSecret: undefined }));
    try {
      const unsigned = await import("./offline-erasure-epoch");
      expect(() =>
        unsigned.signOfflineErasureEpoch({ ...scope(), epoch: 0, snapshotRevision: 1 }),
      ).toThrow("AUTH_SECRET is required to sign offline manifest epochs");
    } finally {
      vi.doUnmock("@/lib/accounts/auth-secret");
      vi.resetModules();
    }
  });
});
