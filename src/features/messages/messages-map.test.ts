import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ZodObject, ZodType } from "zod";
import { notificationSchema } from "@/lib/messages/notifications";
import { QUIET_HOURS_EXEMPT_KINDS } from "@/lib/messages/send-window";

/** Every kind in the union, read through the parsed schema as `kinds.test.ts` does. */
function schemaKinds(): string[] {
  const union = (
    notificationSchema as unknown as { def: { left: { def: { options: ZodType[] } } } }
  ).def.left.def.options;
  return [
    ...new Set(
      union.flatMap((option) => {
        const nested = (option as unknown as { def: { options?: ZodType[] } }).def.options;
        return (nested ?? [option]).map((branch) => {
          const shape = (branch as ZodObject).def.shape as Record<string, ZodType>;
          return (shape.kind as unknown as { def: { values: string[] } }).def.values[0] ?? "";
        });
      }),
    ),
  ].sort();
}

/** The README table's rows, by kind, as its cells. */
function mapRows(): Map<string, string[]> {
  const readme = readFileSync(join(__dirname, "README.md"), "utf8");
  const rows = new Map<string, string[]>();
  for (const line of readme.split("\n")) {
    const match = /^\| `([a-z0-9_]+)` \|(.*)\|$/.exec(line);
    if (match?.[1] && match[2] !== undefined) {
      rows.set(
        match[1],
        match[2].split("|").map((cell) => cell.trim()),
      );
    }
  }
  return rows;
}

describe("the messages map", () => {
  it("has exactly one row for every notification kind", () => {
    expect([...mapRows().keys()].sort()).toEqual(schemaKinds());
  });

  it("marks exactly the quiet-hours exempt kinds as exempt", () => {
    const exempt = [...mapRows()]
      .filter(([, cells]) => cells[2] === "exempt")
      .map(([kind]) => kind)
      .sort();
    expect(exempt).toEqual([...QUIET_HOURS_EXEMPT_KINDS].sort());
  });
});
