import { describe, expect, it } from "vitest";
import { toContactAddress, toEmail, toEmailOrNull } from "./email";

describe("toEmail", () => {
  it("lower-cases and trims, however the address was typed", () => {
    expect(toEmail("  Ana@Example.COM ")).toBe("ana@example.com");
  });

  it("changes the form only, never refusing a string that is no address", () => {
    expect(toEmail("Not An Address")).toBe("not an address");
  });
});

describe("toEmailOrNull", () => {
  it.each([null, undefined, "", "   "])("reads %j as no address", (raw) => {
    expect(toEmailOrNull(raw)).toBeNull();
  });

  it("reads anything else as toEmail does", () => {
    expect(toEmailOrNull(" Ana@Example.com")).toBe("ana@example.com");
  });
});

describe("toContactAddress", () => {
  it.each([
    [" Ana@Example.com ", "ana@example.com"],
    ["+13055550142", "+13055550142"],
    ["[redacted]", "[redacted]"],
    ["DiveShop", "DiveShop"],
  ])("stores %j as %j", (raw, stored) => {
    expect(toContactAddress(raw)).toBe(stored);
  });
});
