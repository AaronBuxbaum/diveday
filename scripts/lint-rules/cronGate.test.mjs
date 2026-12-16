import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/api/cron/reminders/route.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "cronGate");

const GATED = `import { cronRoute } from "@/features/platform/cron-route";
export const GET = cronRoute({ name: "reminders", run: async () => ({}) });`;

describe("cronGate", () => {
  it.each([
    ["a route with no gate", "export const GET = () => new Response(null);"],
    [
      "a gate named only in a comment",
      "// uses cronRoute( later\nexport const GET = () => new Response(null);",
    ],
    [
      "a gate named only in a string",
      'const NOTE = "requireCronSecret(request)";\nexport const GET = () => new Response(NOTE);',
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toHaveLength(1);
  });

  it("refuses each ungated handler", () => {
    const body = "export const GET = () => new Response(null);\nexport const POST = GET;";
    expect(lint(body)).toEqual([`${FILE}:1`, `${FILE}:2`]);
  });

  it.each([
    [
      "a hand compare of the header",
      `${GATED}\nexport const ok = (r) => r.headers.get("authorization") !== "Bearer x";`,
    ],
    ["a loose compare", `${GATED}\nexport const ok = (authorization, s) => authorization == s;`],
    [
      "the header in a template",
      `${GATED}\nexport const ok = (r, s) => r.headers.get(\`Authorization\`) === s;`,
    ],
    [
      "the header bound to a name",
      `${GATED}\nexport const pick = (r) => { const header = r.headers.Authorization; return header; };`,
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBeGreaterThan(0);
  });

  it.each([
    ["cronRoute", GATED],
    [
      "requireCronSecret",
      `import { requireCronSecret } from "@/features/platform/cron-auth";
export async function GET(request) {
  const denied = requireCronSecret(request);
  if (denied) return denied;
  return new Response(null);
}`,
    ],
    [
      "a gate reached through a namespace",
      `import * as gate from "@/features/platform/cron-route";
export const GET = gate.cronRoute({ name: "x", run: async () => ({}) });`,
    ],
  ])("leaves a route gated by %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("covers nested routes and leaves tests and other routes alone", () => {
    const bare = "export const GET = () => new Response(null);";
    expect(lint(bare, "src/app/api/cron/a/b/route.ts")).toHaveLength(1);
    expect(lint(bare, "src/app/api/cron/reminders/route.test.ts")).toEqual([]);
    expect(lint(bare, "src/app/api/cron/reminders/helpers.ts")).toEqual([]);
    expect(lint(bare, "src/app/api/stripe/webhook/route.ts")).toEqual([]);
  });

  it("runs without erroring on a gated route", () => {
    expect(lintFixtures({ [FILE]: `${GATED}\n` }).errored).toEqual([]);
  });
});
