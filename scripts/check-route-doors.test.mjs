import { describe, expect, it } from "vitest";
import {
  DOORS,
  handlersWithNoDoor,
  PUBLIC_HANDLERS,
  publicRouteProblems,
} from "./check-route-doors.mjs";

const door = 'import { tokenRoute } from "@/features/platform/token-route";\n';

describe("handlersWithNoDoor", () => {
  it.each(Object.entries(DOORS))("accepts a handler %s made", (name, module) => {
    const source = `import { other, ${name} } from "${module}";\nexport const GET = ${name}({ run });\n`;
    expect(handlersWithNoDoor(source)).toEqual([]);
  });

  it("accepts a door with type arguments, and an import over several lines", () => {
    const source =
      'import {\n  type TokenRoute,\n  tokenRoute,\n} from "@/features/platform/token-route";\nexport const GET = tokenRoute<Opened, Params>({ run });\n';
    expect(handlersWithNoDoor(source)).toEqual([]);
  });

  it.each([
    ["a bare function", "export async function GET(request: Request) {}"],
    ["a bare arrow", "export const GET = async () => new Response();"],
    ["another wrapper", "export const GET = timed(tokenRoute({ run }));"],
    ["a handler exported by name", "const GET = tokenRoute({ run });\nexport { GET };"],
    ["a renamed handler", "export { handler as GET };"],
    ["a re-exported handler", 'export { GET } from "../route";'],
    ["a destructured handler", "export const { GET } = handlers;"],
    ["a typed handler", "export const GET: Handler = async () => new Response();"],
  ])("refuses %s, even in a file that imports a door", (_name, body) => {
    expect(handlersWithNoDoor(`${door}${body}\n`)).toEqual(["GET"]);
  });

  it("refuses a star re-export, whose handlers it cannot see", () => {
    expect(handlersWithNoDoor('export * from "./handlers";\n')).toEqual(["*"]);
  });

  it("refuses a local function that borrows a door's name", () => {
    expect(
      handlersWithNoDoor(
        "const tokenRoute = (spec) => spec.run;\nexport const GET = tokenRoute({ run });\n",
      ),
    ).toEqual(["GET"]);
    expect(
      handlersWithNoDoor(
        'import { tokenRoute } from "./mine";\nexport const GET = tokenRoute({});\n',
      ),
    ).toEqual(["GET"]);
  });

  it("counts each handler, and leaves route config and types alone", () => {
    const source = `${door}export const maxDuration = 5;
export type GETResult = string;
export const GET = tokenRoute({ run });
export async function POST() {}
export const DELETE = POST;
`;
    expect(handlersWithNoDoor(source)).toEqual(["POST", "DELETE"]);
  });
});

describe("publicRouteProblems", () => {
  const listed = ["GET src/app/open/route.ts"];
  const open = (reason, method = "GET") =>
    `import { publicRoute } from "@/features/platform/public-route";
export const ${method} = publicRoute({ openBecause: ${reason}, run });
`;
  const check = (file, source, list = listed) => publicRouteProblems({ [file]: source }, list);

  it("holds the list at its size, so one more public handler edits this answer", () => {
    expect(PUBLIC_HANDLERS).toHaveLength(6);
  });

  it("accepts a listed handler that says why it is open", () => {
    expect(check("src/app/open/route.ts", open('"every crawler reads it"'))).toEqual([]);
  });

  it("refuses a public handler that is not on the list, by file and by method", () => {
    const why = '"every crawler reads it"';
    expect(check("src/app/new/route.ts", open(why), [])).toEqual([
      expect.stringMatching(/^GET src\/app\/new\/route\.ts: .*not on the list/),
    ]);
    const both = `${open(why)}export const POST = publicRoute({ openBecause: ${why}, run });\n`;
    expect(check("src/app/open/route.ts", both)).toEqual([
      expect.stringMatching(/^POST src\/app\/open\/route\.ts: .*not on the list/),
    ]);
  });

  it.each(['""', '"  "', "reason", "`${why}`"])("refuses the reason %s", (reason) => {
    expect(check("src/app/open/route.ts", open(reason))).toEqual([
      expect.stringContaining("openBecause"),
    ]);
  });

  it.each([
    "src/app/shop/route.ts",
    "src/app/shop/[shopSlug]/reports/card/route.tsx",
    "src/app/(staff)/shop/[shopSlug]/x/route.ts",
    "src/app/api/cron/usage/route.ts",
  ])("refuses %s even when it is listed", (file) => {
    expect(check(file, open('"it is fine"'), [`GET ${file}`])).toEqual([
      expect.stringContaining("never open to everyone"),
    ]);
  });

  it("refuses a listed handler that is no longer public", () => {
    expect(check("src/app/other/route.ts", door)).toEqual([
      expect.stringMatching(/^GET src\/app\/open\/route\.ts: .*Take it off/),
    ]);
  });
});
