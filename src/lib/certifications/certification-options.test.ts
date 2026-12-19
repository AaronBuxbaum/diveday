import { describe, expect, it } from "vitest";
import { diveSpecialty } from "@/db/schema";
import { DIVE_SPECIALTIES, isDiveSpecialty } from "./certification-options";

describe("the dive specialties", () => {
  it("are the database enum, in the order rendered", () => {
    expect(diveSpecialty.enumValues).toEqual([...DIVE_SPECIALTIES]);
  });

  it("names a specialty only by its exact code", () => {
    for (const specialty of DIVE_SPECIALTIES) expect(isDiveSpecialty(specialty)).toBe(true);
    expect(isDiveSpecialty("nitrox")).toBe(false);
    expect(isDiveSpecialty("toString")).toBe(false);
  });
});
