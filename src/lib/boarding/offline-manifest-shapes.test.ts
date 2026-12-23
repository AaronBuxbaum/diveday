import { describe, expect, it } from "vitest";
import { snapshot } from "@/test/substrate-fixtures/lib/offline-manifests-fixtures";
import { isOfflineManifestPayload, offlineManifestSnapshotIssued } from "./offline-manifest-shapes";

const { shop, manifests } = snapshot();
const [manifest] = manifests;

describe("isOfflineManifestPayload", () => {
  it.each([
    ["a whole copy", { shop, manifests }],
    ["a copy of one checkpoint", { shop, manifests: [manifest] }],
  ])("accepts %s", (_what, copy) => {
    expect(isOfflineManifestPayload(copy)).toBe(true);
  });

  it.each([
    ["nothing", null],
    ["no shop", { manifests }],
    ["a shop with no slug", { shop: { name: shop.name }, manifests }],
    ["no manifests", { shop }],
    ["manifests that are not a list", { shop, manifests: { length: 1, every: () => true } }],
    ["an empty list of manifests", { shop, manifests: [] }],
    ["manifests that name no trip", { shop, manifests: [{ trip: {} }] }],
    ["one manifest that names no trip", { shop, manifests: [manifest, {}] }],
  ])("refuses %s", (_what, copy) => {
    expect(isOfflineManifestPayload(copy)).toBe(false);
  });
});

describe("offlineManifestSnapshotIssued", () => {
  const issued = { snapshotId: "snapshot-1", erasureEpochToken: "3.1.signature" };

  it("reads the id and the token, and nothing else", () => {
    expect(offlineManifestSnapshotIssued({ ...issued, extra: true })).toEqual(issued);
  });

  it.each([
    ["nothing", null],
    ["no id", { ...issued, snapshotId: undefined }],
    ["an id that is not text", { ...issued, snapshotId: 1 }],
    ["no token", { ...issued, erasureEpochToken: undefined }],
    ["a token that is not text", { ...issued, erasureEpochToken: 1 }],
  ])("refuses an answer with %s", (_what, answer) => {
    expect(offlineManifestSnapshotIssued(answer)).toBeNull();
  });
});
