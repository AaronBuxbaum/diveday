import { describe, expect, it } from "vitest";
import { compareDoors, DOORS, handlersWithNoDoor } from "./check-route-doors.mjs";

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

describe("compareDoors", () => {
  it("refuses a new route with no door and a banked route that gains one", () => {
    const refused = compareDoors({ "a/route.ts": 1, "b/route.ts": 2 }, { "b/route.ts": 1 });
    expect(refused).toHaveLength(2);
    expect(refused[0]).toMatch(/^a\/route\.ts: 1 handler\(s\) with no door, 0 banked/);
  });

  it("lets a banked route stand", () => {
    expect(compareDoors({ "b/route.ts": 1 }, { "b/route.ts": 1 })).toEqual([]);
  });
});
