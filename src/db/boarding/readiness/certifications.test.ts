import { describe, expect, it } from "vitest";
import { subjectColumns } from "./certifications";

describe("a card's subject", () => {
  const carried = { level: "rescue", specialty: "deep" } as const;

  it("writes only the column its kind carries, whatever else the caller's object holds", () => {
    const level = { ...carried, kind: "level" } as const;
    const specialty = { ...carried, kind: "specialty" } as const;
    const nitrox = { ...carried, kind: "nitrox" } as const;

    expect(subjectColumns(level)).toEqual({ kind: "level", level: "rescue", specialty: null });
    expect(subjectColumns(specialty)).toEqual({
      kind: "specialty",
      level: null,
      specialty: "deep",
    });
    expect(subjectColumns(nitrox)).toEqual({ kind: "nitrox", level: null, specialty: null });
  });
});
