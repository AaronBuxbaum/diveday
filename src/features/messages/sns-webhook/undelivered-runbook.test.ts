// Pins the runbook step that empties an undelivered-message queue one message at a time.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("clears a queue message by message, never by emptying it unread", () => {
  const runbook = readFileSync("docs/engineering/ses-email-runbook.md", "utf8");
  const start = runbook.indexOf("### Messages the app never took");
  expect(start).toBeGreaterThan(-1);
  const section = runbook.slice(start, runbook.indexOf("**Reading a raw message by hand**", start));
  expect(section).toContain("receive-message");
  expect(section).toContain("delete-message");
  expect(section).not.toMatch(/purge/i);
});
