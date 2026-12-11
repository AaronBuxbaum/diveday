import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/api/test/seed-thing/route.ts";
const IMPORTS = `import { defineTestRoute } from "@/features/platform/e2e-test-routes";\n`;
const lint = (body, file = FILE) => refusals({ [file]: `${IMPORTS}${body}\n` }, "testRoute");

describe("testRoute", () => {
  it.each([
    [
      "a handler that reads the body before anything",
      "export async function POST(request: Request) {\n  await request.json();\n  return new Response();\n}",
    ],
    [
      "a handler arrow",
      "export const GET = async (request: Request) => new Response(request.url);",
    ],
    [
      "a handler wrapped in something else",
      "export const DELETE = withLogging(async () => new Response());",
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:2`]);
  });

  it("refuses a nested route too", () => {
    const file = "src/app/api/test/shop/nested/route.ts";
    expect(lint("export function PATCH() {\n  return new Response();\n}", file)).toEqual([
      `${file}:2`,
    ]);
  });

  it("passes a handler the door made, and leaves helpers and other routes alone", () => {
    expect(
      lint(
        "function helper() {\n  return 1;\n}\nexport const POST = defineTestRoute(async () => Response.json(helper()));\nexport const dynamic = 'force-dynamic';",
      ),
    ).toEqual([]);
    expect(
      lint(
        "export async function POST() {\n  return new Response();\n}",
        "src/app/api/cron/x/route.ts",
      ),
    ).toEqual([]);
  });
});
