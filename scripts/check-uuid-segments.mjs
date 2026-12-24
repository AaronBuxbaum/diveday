import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { appFiles, pageRoutes } from "./source-tree.mjs";
import { declaredUuids } from "./staff-page-declaration.mjs";

/**
 * Every dynamic route segment that names a database row -- `[id]`, `[tripId]`,
 * `[personId]` -- must be narrowed with `uuidParam()` or `isUuid()` before the
 * page's or route handler's first read, so an unparseable id is its own 404.
 *
 * Postgres does not coerce a malformed literal in `"orders"."id" = $1`: it raises
 * `invalid input syntax for type uuid`, a 500 where a 404 belongs, on anonymous
 * public pages too. Not enforced inside `src/db`: only the layer that knows the
 * string arrived from a URL gets to shrug at it.
 *
 * For each `page.tsx` and `route.ts` under a matching dynamic segment, it resolves the local
 * name the segment is destructured into (`{ id: tripId }` -> `tripId`) and
 * requires that call on it somewhere in the file; it does not verify the call
 * sits above the first query. A handler that never reads `params` is left alone. A segment that is not a uuid takes a name
 * the id pattern does not match (`[slug]`, `[token]`).
 *
 * @guard uuid-segments
 * @rule surfaces
 */

const ROOT = process.cwd();
const APP_ROOT = "src/app";

/** `[id]`, `[tripId]`, `[personId]` -- but not `[slug]`, `[token]`, `[shopSlug]`. */
const ID_SEGMENT = /^\[(id|[a-z][a-zA-Z]*Id)\]$/;

const PHOTO_FILE_NAME_SEGMENT = "[assetId]";

const ROUTES_WHOSE_QUERY_NARROWS_THE_ID = "src/app/api/medical-clearances/";

/**
 * Type positions, which wear the same `name: value` shape as a destructuring
 * rename. `params: Promise<{ shopSlug: string; id: string }>` would otherwise
 * read as "`id` is bound to `string`".
 */
const TYPE_NAMES = new Set(["string", "number", "boolean", "unknown", "any", "undefined", "null"]);

/**
 * Every local name a route param could be bound to. `{ shopSlug, id: tripId }`
 * binds `id` to `tripId`; `{ shopSlug, tripId }` binds it to itself. Both forms
 * are accepted rather than resolved to one, because a file may legitimately
 * destructure the same param twice (a page body and its `generateMetadata`)
 * under different names.
 */
function localNamesFor(contents, param) {
  const names = new Set([param]);
  const renames = contents.matchAll(new RegExp(`\\b${param}\\s*:\\s*([A-Za-z_$][\\w$]*)`, "g"));
  for (const [, name] of renames) if (!TYPE_NAMES.has(name)) names.add(name);
  return names;
}

const handlers = (await appFiles(ROOT, APP_ROOT))
  .map((file) => file.split(path.sep).join("/"))
  .filter(
    (file) => /\/route\.tsx?$/.test(file) && !file.startsWith(ROUTES_WHOSE_QUERY_NARROWS_THE_ID),
  )
  .map((file) => ({ file, segments: file.split("/"), handler: true }));
const pages = (await pageRoutes(ROOT, APP_ROOT)).map(({ page, segments }) => ({
  file: page,
  segments,
  handler: false,
}));

const violations = [];

for (const { file, segments: routeSegments, handler } of [...pages, ...handlers]) {
  const segments = routeSegments.filter(
    (segment) => ID_SEGMENT.test(segment) && !(handler && segment === PHOTO_FILE_NAME_SEGMENT),
  );
  if (segments.length === 0) continue;

  const contents = await readFile(path.join(ROOT, file), "utf8");
  if (handler && !/\bparams\b/.test(contents)) continue;
  const declared = declaredUuids(contents);
  for (const segment of segments) {
    const param = segment.slice(1, -1);
    if (declared.includes(param)) continue;
    const locals = [...localNamesFor(contents, param)];
    const guarded = locals.some((local) =>
      new RegExp(`(?:uuidParam|isUuid)\\(\\s*(?:params\\.)?${local}\\s*\\)`).test(contents),
    );
    if (!guarded) {
      violations.push(
        `${file}: [${param}] reaches a query unguarded (expected uuidParam(${locals.join(") or uuidParam(")}))`,
      );
    }
  }
}

if (violations.length > 0) {
  console.error(`Unguarded uuid path segments:\n${violations.map((v) => `- ${v}`).join("\n")}`);
  console.error(
    "Name the segment in the page's `staffPage(Body, { uuids: [...] })` declaration, or add `if (!uuidParam(<segment>)) notFound();` above the page's first database read. Comparing a non-uuid literal against a `uuid` column raises in Postgres, so without it a mistyped URL is a 500 where the page's own notFound() belongs. A route handler answers its own 404: `if (!isUuid(id)) return new Response(\"Not found\", { status: 404 });`.",
  );
  console.error(
    "A `generateMetadata` in the same file runs its own read and needs its own guard -- it cannot call notFound(), so it returns the fallback metadata instead.",
  );
  console.error(
    "If the segment genuinely is not a uuid, name it for what it is (`[slug]`, `[token]`), which the id pattern does not match.",
  );
  process.exit(1);
}

console.log("uuid-segments: every [id]/[*Id] route segment is narrowed before its first read");
