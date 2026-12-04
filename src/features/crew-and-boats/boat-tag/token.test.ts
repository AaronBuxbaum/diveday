import { describe, expect, it } from "vitest";
import { boatIdFromTag, boatTagPath, boatTagToken, isBoatTagReturn } from "./token";

const BOAT = "0b7f1c2e-4a5d-4e6f-8a9b-0c1d2e3f4a5b";
const OTHER = "9b7f1c2e-4a5d-4e6f-8a9b-0c1d2e3f4a5b";
const SECRET = "a-test-secret-that-is-at-least-32-bytes-long";

describe("boat tag tokens", () => {
  it("round-trips a boat id", () => {
    expect(boatIdFromTag(boatTagToken(BOAT, SECRET), SECRET)).toBe(BOAT);
  });

  it("is stable: one boat has one tag, so a printed sticker keeps working", () => {
    expect(boatTagToken(BOAT, SECRET)).toBe(boatTagToken(BOAT, SECRET));
    expect(boatTagToken(BOAT, SECRET)).not.toBe(boatTagToken(OTHER, SECRET));
  });

  it("is short enough for a small code: 22 id characters, a dot and 22 tag characters", () => {
    expect(boatTagToken(BOAT, SECRET)).toMatch(/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}$/);
    expect(boatTagPath(boatTagToken(BOAT, SECRET))).toBe(`/b/${boatTagToken(BOAT, SECRET)}`);
  });

  it("refuses a tag signed under another secret", () => {
    expect(boatIdFromTag(boatTagToken(BOAT, SECRET), `${SECRET}-rotated`)).toBeNull();
  });

  it("refuses one boat's tag carrying another boat's id", () => {
    const [, tag] = boatTagToken(BOAT, SECRET).split(".");
    const [otherId] = boatTagToken(OTHER, SECRET).split(".");
    expect(boatIdFromTag(`${otherId}.${tag}`, SECRET)).toBeNull();
  });

  it.each([
    "",
    "nope",
    "a.b.c",
    `${"a".repeat(22)}.${"b".repeat(21)}é`,
    `${"!".repeat(22)}.${"b".repeat(22)}`,
  ])("refuses %j without throwing", (token) => {
    expect(() => boatIdFromTag(token, SECRET)).not.toThrow();
    expect(boatIdFromTag(token, SECRET)).toBeNull();
  });

  it("refuses everything when no secret is configured", () => {
    expect(boatIdFromTag(boatTagToken(BOAT, SECRET), undefined)).toBeNull();
    expect(() => boatTagToken(BOAT, undefined)).toThrow();
  });

  it("lets a sign-in return to a tag's own path and nowhere else", () => {
    expect(isBoatTagReturn(boatTagPath(boatTagToken(BOAT, SECRET)))).toBe(true);
    for (const other of [
      "/b/x",
      "//evil.example/b/x",
      `/b/${"a".repeat(22)}.${"b".repeat(22)}/..`,
      null,
    ])
      expect(isBoatTagReturn(other)).toBe(false);
  });
});
