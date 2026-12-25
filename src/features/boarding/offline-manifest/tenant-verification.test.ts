import { describe, expect, it } from "vitest";
import {
  TENANT_UNVERIFIED,
  type TenantVerificationEvent,
  tenantVerificationReducer,
} from "./tenant-verification";

const applied = (...events: TenantVerificationEvent[]) =>
  events.reduce(tenantVerificationReducer, TENANT_UNVERIFIED);

describe("tenantVerificationReducer", () => {
  it("starts with no shop verified and no change to wait for", () => {
    expect(TENANT_UNVERIFIED).toEqual({
      verifiedRevision: 0,
      changeRevision: 0,
      changePending: false,
    });
  });

  it("counts each answer", () => {
    expect(applied("verified", "verified")).toEqual({
      verifiedRevision: 2,
      changeRevision: 0,
      changePending: false,
    });
  });

  it("hides the roster from a shop change until a shop is verified again", () => {
    expect(applied("verified", "changed")).toEqual({
      verifiedRevision: 1,
      changeRevision: 1,
      changePending: true,
    });
    expect(applied("verified", "changed", "verified").changePending).toBe(false);
  });

  it("asks again without hiding or revealing anything", () => {
    expect(applied("ask-again")).toEqual({ ...TENANT_UNVERIFIED, changeRevision: 1 });
    expect(applied("changed", "ask-again")).toEqual({
      verifiedRevision: 0,
      changeRevision: 2,
      changePending: true,
    });
  });
});
