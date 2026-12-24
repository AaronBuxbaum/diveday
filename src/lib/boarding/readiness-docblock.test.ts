// source-read-ok: the subject is a comment: which door raises `identityUnconfirmed`, and which no longer does.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `identity_unconfirmed` has two raisers — the by-email reuse and the counter's
 * name-match prompt — and `src/db/bookings/bookings/` documents both
 * where it sets the flag. The module that turns the flag into a boarding
 * blocker described only the by-email one, which is the doc a staffer's
 * question ("how did a tap at the counter produce this?") lands on
 * (`dive-domain-expert`, the RFH-07 layer).
 *
 * A text scan over the source, in the spirit of `src/test/db-template.test.ts`:
 * it cannot judge prose, and it fails only when the second door goes unnamed
 * again.
 */
describe("the identity-unconfirmed docblock", () => {
  it("names the one door that raises the flag, and the address that no longer does", async () => {
    const source = await readFile(
      path.join(process.cwd(), "src/lib/boarding/readiness/calculate.ts"),
      "utf8",
    );
    const start = source.indexOf("identityUnconfirmed?: boolean;");
    expect(start).toBeGreaterThan(-1);
    const docblock = source.slice(Math.max(0, start - 1400), start);
    const block = docblock.slice(docblock.lastIndexOf("/**"));
    expect(block).toContain("H-20260724-one-person-per-email");
    // The counter's prompt, and the shared address that gets its own record.
    expect(block).toMatch(/name-match prompt/);
    expect(block).toMatch(/record of their own/);
    // Where each is argued, so this stays a pointer rather than a second copy.
    expect(block).toContain("nameMatchLeavesIdentityInDoubt");
  });
});
