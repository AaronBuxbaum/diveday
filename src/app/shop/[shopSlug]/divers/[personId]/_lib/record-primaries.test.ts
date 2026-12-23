// source-read-ok: there when the rule was set
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * **The record has exactly one primary-weight control.** The second of the two rules ADR
 * 20260827-people-not-lists pins on the diver record ("Book them on a departure is the page's **one
 * primary**").
 */

const ROUTE = join(process.cwd(), "src/app/shop/[shopSlug]/divers/[personId]");

/** The files that may each hold one primary, and why — see the docstring above. */
const ALLOWED = new Set(["BookActivity.tsx", "RestoreDiver.tsx"]);

/** The argument text of every `buttonClass(...)` call in a source file. */
function buttonClassCalls(source: string): string[] {
  const calls: string[] = [];
  const needle = "buttonClass(";
  let at = source.indexOf(needle);
  while (at !== -1) {
    let depth = 0;
    let end = at + needle.length - 1;
    for (; end < source.length; end += 1) {
      if (source[end] === "(") depth += 1;
      else if (source[end] === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    calls.push(source.slice(at + needle.length, end));
    at = source.indexOf(needle, end);
  }
  return calls;
}

function tsxFilesUnder(dir: string): { name: string; path: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return tsxFilesUnder(path);
    if (!entry.name.endsWith(".tsx") || entry.name.endsWith(".test.tsx")) return [];
    return [{ name: entry.name, path }];
  });
}

describe("the diver record's one primary", () => {
  it("has exactly one filled control, in the two mutually exclusive places it may live", () => {
    const holders = tsxFilesUnder(ROUTE)
      .filter(({ path }) =>
        // A call with no `variant:` takes the default, which is `primary`.
        buttonClassCalls(readFileSync(path, "utf8")).some((args) => !args.includes("variant:")),
      )
      .map(({ name }) => name)
      .sort();
    expect(holders).toEqual([...ALLOWED].sort());
  });

  it("keeps Book and Restore off the screen at the same time", () => {
    // The page hands `book` only to a live record and mounts `RestoreDiver`
    // only on a removed one, so the two primaries can never render together.
    const page = readFileSync(join(ROUTE, "page-body.tsx"), "utf8");
    expect(page).toContain("removed ? null : (");
    expect(page).toContain("{removed ? (\n        <RestoreDiver");
  });
});
