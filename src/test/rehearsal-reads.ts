import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { getColumns, isTable, isView } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { type CallExpression, type Node, parseSync } from "oxc-parser";
import * as schema from "@/db/schema";

const DEPARTURE_TABLES = new Set(["trips", "bookings"]);

const tables = Object.entries(schema).flatMap(([name, value]) =>
  value instanceof PgTable ? [{ name, config: getTableConfig(value) }] : [],
);

const departureColumns = new Set(
  tables.flatMap(({ config }) =>
    config.foreignKeys.flatMap((key) => {
      const { columns, foreignTable } = key.reference();
      return DEPARTURE_TABLES.has(getTableConfig(foreignTable).name)
        ? columns.map((column) => column.name).filter((column) => column !== "shop_id")
        : [];
    }),
  ),
);

/** `trips`, and every table or view with a key to a departure or to a seat on one. */
export const DEPARTURE_ROWS: ReadonlySet<string> = new Set([
  "trips",
  "tripsWithDeleted",
  ...Object.entries(schema).flatMap(([name, value]) =>
    (isTable(value) || isView(value)) &&
    Object.values(getColumns(value)).some((column) => departureColumns.has(column.name))
      ? [name]
      : [],
  ),
]);

const READS = new Set([
  "from",
  "$count",
  "innerJoin",
  "leftJoin",
  "rightJoin",
  "fullJoin",
  "crossJoin",
]);

/** Where a call holds a condition every row must meet; an outer join's `on` drops no row. */
const CONDITION_AT = new Map([
  ["where", 0],
  ["innerJoin", 1],
  ["$count", 1],
]);
const LEAVES_REHEARSALS_OUT = new Set([
  "notRehearsal",
  "noDepartureOrNotRehearsal",
  "realDepartures",
]);

type Declared = { init?: Node; typeName?: string };
type Scope = { imported: Map<string, string>; declared: Map<string, Declared[]> };

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && "type" in value;

function childrenOf(node: Node): Node[] {
  return Object.values(node).flat().filter(isNode);
}

function visit(node: Node, enter: (node: Node, ancestors: readonly Node[]) => void) {
  const ancestors: Node[] = [];
  const step = (at: Node) => {
    enter(at, ancestors);
    ancestors.push(at);
    for (const child of childrenOf(at)) step(child);
    ancestors.pop();
  };
  step(node);
}

const calledName = (node: Node): string | null =>
  node.type === "CallExpression" && node.callee.type === "Identifier" ? node.callee.name : null;

function methodOf(node: Node): string | null {
  if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression") return null;
  return node.callee.property.type === "Identifier" ? node.callee.property.name : null;
}

function scopeOf(program: Node): Scope {
  const scope: Scope = { imported: new Map(), declared: new Map() };
  const declare = (name: string, declared: Declared) =>
    scope.declared.set(name, [...(scope.declared.get(name) ?? []), declared]);
  visit(program, (node, ancestors) => {
    if (node.type === "ImportDeclaration" && node.source.value.startsWith("@/db/schema")) {
      for (const specifier of node.specifiers)
        if (specifier.type === "ImportSpecifier" && specifier.imported.type === "Identifier")
          scope.imported.set(specifier.local.name, specifier.imported.name);
    }
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier")
      declare(node.id.name, node.init ? { init: node.init } : {});
    const parent = ancestors.at(-1);
    if (node.type === "Identifier" && parent && "params" in parent) {
      const type = node.typeAnnotation?.typeAnnotation;
      const name = type?.type === "TSTypeReference" ? type.typeName : null;
      declare(node.name, name?.type === "Identifier" ? { typeName: name.name } : {});
    }
  });
  return scope;
}

/** `eq(…)` and the like are not looked into: only what must hold for every row counts. */
function leavesRehearsalsOut(condition: Node, scope: Scope): boolean {
  const name = calledName(condition);
  if (name && LEAVES_REHEARSALS_OUT.has(name)) return true;
  if (name === "and" && condition.type === "CallExpression")
    return condition.arguments.some((part) => leavesRehearsalsOut(part, scope));
  if (condition.type !== "Identifier") return false;
  const declared = scope.declared.get(condition.name) ?? [];
  return (
    declared.length > 0 &&
    declared.every(
      ({ init, typeName }) =>
        typeName === "RealDepartures" || (init !== undefined && leavesRehearsalsOut(init, scope)),
    )
  );
}

type Source = "departure" | "included" | "other" | "unknown";

const holdsDepartureRows = (sources: readonly Source[]) =>
  !sources.includes("included") && sources.some((source) => source !== "other");

function sourceOf(table: Node, scope: Scope): Source {
  const wrapper = calledName(table);
  if (wrapper && table.type === "CallExpression") {
    const [inner] = table.arguments;
    const within = inner ? sourceOf(inner, scope) : "unknown";
    return wrapper === "includingRehearsals" ? "included" : within;
  }
  if (table.type !== "Identifier") return "unknown";
  const imported = scope.imported.get(table.name);
  if (imported) return DEPARTURE_ROWS.has(imported) ? "departure" : "other";
  const declared = scope.declared.get(table.name) ?? [];
  const sources = declared.map(({ init }): Source => {
    if (!init) return "unknown";
    return methodOf(init) === "as" || methodOf(init) === "with" ? "other" : sourceOf(init, scope);
  });
  return sources.find((source) => source !== "other") ?? (sources.length ? "other" : "unknown");
}

/** The calls chained onto `read`, and what the finished chain is handed to. */
function chainOn(read: Node, ancestors: readonly Node[]) {
  const calls: CallExpression[] = [];
  let whole = read;
  for (const parent of ancestors.toReversed()) {
    if (parent.type === "MemberExpression" && parent.object === whole) continue;
    const chained =
      parent.type === "CallExpression" &&
      parent.callee.type === "MemberExpression" &&
      parent.callee.object === whole;
    if (!chained) return { calls, handedTo: parent };
    calls.push(parent);
    whole = parent;
  }
  return { calls, handedTo: null };
}

const isArray = (node: Node) => node.type === "Identifier" && node.name === "Array";

function opensQuery(node: Node): node is CallExpression {
  if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression") return false;
  const name = methodOf(node);
  return name === "$count" || (name === "from" && !isArray(node.callee.object));
}

const meansRehearsals = (node: Node | null) =>
  node !== null && calledName(node) === "includingRehearsals";

function queryForgets(chain: readonly CallExpression[], scope: Scope): boolean {
  const sources = chain
    .filter((call) => READS.has(methodOf(call) ?? ""))
    .map(({ arguments: [table] }) => (table ? sourceOf(table, scope) : "unknown"));
  if (!holdsDepartureRows(sources)) return false;
  return !chain.some((call) => {
    const at = CONDITION_AT.get(methodOf(call) ?? "");
    const condition = at === undefined ? undefined : call.arguments[at];
    return condition !== undefined && leavesRehearsalsOut(condition, scope);
  });
}

function rawSqlForgets(node: Node, scope: Scope): boolean {
  if (node.type !== "TaggedTemplateExpression") return false;
  if (node.tag.type !== "Identifier" || node.tag.name !== "sql") return false;
  const text = node.quasi.quasis.map((quasi) => quasi.value.raw);
  const sources = node.quasi.expressions
    .filter(
      (table, index) =>
        table.type !== "MemberExpression" && /\b(?:from|join)\s+$/i.test(text[index] ?? ""),
    )
    .map((table) => sourceOf(table, scope));
  return (
    holdsDepartureRows(sources) && !text.some((part) => /\band not \w+\.is_rehearsal\b/.test(part))
  );
}

/** The line of every read of a departure's rows that neither leaves rehearsals out nor says it means them. */
export function readsThatForgetRehearsals(source: string, file = "read.ts"): number[] {
  const { program } = parseSync(file, source);
  const scope = scopeOf(program);
  const lines: number[] = [];
  visit(program, (node, ancestors) => {
    const { calls, handedTo } = chainOn(node, ancestors);
    const forgets = opensQuery(node)
      ? queryForgets([node, ...calls], scope)
      : rawSqlForgets(node, scope);
    if (!forgets || meansRehearsals(handedTo)) return;
    const at = opensQuery(node) ? node.callee.end : node.start;
    lines.push(source.slice(0, at).split("\n").length);
  });
  return lines;
}

/** What each read marked `undecided:` in `source` leaves open. */
export function openRehearsalQuestions(source: string, file = "read.ts"): string[] {
  const { program } = parseSync(file, source);
  const scope = scopeOf(program);
  const questions = new Set<string>();
  visit(program, (node) => {
    if (node.type !== "CallExpression" || !meansRehearsals(node)) return;
    const [, why] = node.arguments;
    const said =
      why?.type === "Identifier" ? scope.declared.get(why.name)?.map(({ init }) => init) : [why];
    for (const words of said ?? [])
      if (words?.type === "Literal" && typeof words.value === "string")
        if (words.value.startsWith("undecided: ")) questions.add(words.value.slice(11));
  });
  return [...questions];
}

const ROOT = process.cwd();

/** The product source files at `place`, a folder or one file. */
export function productFiles(place: string): string[] {
  const at = path.join(ROOT, place);
  if (!existsSync(at)) return [];
  if (!statSync(at).isDirectory()) return [place];
  return readdirSync(at, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.(?:test|test-support)\.tsx?$/.test(file))
    .map((file) => path.posix.join(place, file))
    .toSorted();
}

export const readSource = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
