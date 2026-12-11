import { SQL } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { crewMarks, seatMarks } from "@/db/schema";
import { markWithNewer } from "./roll-call-order";

describe("markWithNewer", () => {
  it.each([
    ["seat marks", seatMarks],
    ["crew marks", crewMarks],
  ] as const)("hands back two copies of %s and which is later", (_name, marks) => {
    const pair = markWithNewer(marks, "dock");
    expect(pair.mark.id).toBeDefined();
    expect(pair.newer.id).toBeDefined();
    expect(pair.mark).not.toBe(pair.newer);
    expect(pair.newerIsLater).toBeInstanceOf(SQL);
  });
});
