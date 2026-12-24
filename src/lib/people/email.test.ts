import { describe, expect, it } from "vitest";
import { toEmail, toEmailOrNull } from "./email";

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
