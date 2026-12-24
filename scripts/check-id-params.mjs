import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseSync } from "oxc-parser";
import { filesUnder } from "./files-under.mjs";

/** An exported function takes at most two plain-string ids in a row and at most five arguments.
 *
 * @guard id-params
 * @rule domain
 */
const ROOT = process.cwd();
const MOST_IDS = 2;
const MOST_ARGUMENTS = 5;
const ID = /^id$|Id$/;
const EMPTY = new Set(["TSNullKeyword", "TSUndefinedKeyword"]);

function isPlainString(type) {
  if (type?.type === "TSParenthesizedType") return isPlainString(type.typeAnnotation);
  if (type?.type !== "TSUnionType") return type?.type === "TSStringKeyword";
  const kept = type.types.filter((member) => !EMPTY.has(member.type));
  return kept.length > 0 && kept.every(isPlainString);
}

function isId(param) {
  const target = param.type === "AssignmentPattern" ? param.left : param;
  return (
    target.type === "Identifier" &&
    ID.test(target.name) &&
    (isPlainString(target.typeAnnotation?.typeAnnotation) ||
      (!target.typeAnnotation && typeof param.right?.value === "string"))
  );
}

function longestIdRun(params) {
  let run = 0;
  return Math.max(
    0,
    ...params.map((param) => {
      run = isId(param) ? run + 1 : 0;
      return run;
    }),
  );
}

const WRAPPERS = new Set(["TSAsExpression", "TSSatisfiesExpression", "ParenthesizedExpression"]);

function functionIn(value) {
  if (!value) return undefined;
  if (/^(?:ArrowFunctionExpression|FunctionExpression|FunctionDeclaration)$/.test(value.type))
    return value;
  if (WRAPPERS.has(value.type)) return functionIn(value.expression);
  if (value.type === "CallExpression") return value.arguments.map(functionIn).find(Boolean);
  return undefined;
}

function declaredBy(statement) {
  if (statement?.type === "VariableDeclaration")
    return statement.declarations.map(({ id, init }) => [id.name, functionIn(init)]);
  return [[statement?.id?.name ?? "default", functionIn(statement)]];
}

export function exportedFunctions(program) {
  const declared = new Map(
    program.body
      .flatMap((statement) => declaredBy(statement.declaration ?? statement))
      .filter(([, fn]) => fn),
  );
  const names = program.body.flatMap((statement) => {
    if (statement.type === "ExportDefaultDeclaration")
      return statement.declaration.type === "Identifier"
        ? [statement.declaration.name]
        : declaredBy(statement.declaration).map(([name]) => name);
    if (statement.type !== "ExportNamedDeclaration" || statement.source) return [];
    if (statement.declaration) return declaredBy(statement.declaration).map(([name]) => name);
    return statement.specifiers.map(({ local }) => local.name);
  });
  return [...new Set(names)].flatMap((name) => {
    const fn = declared.get(name);
    return fn ? [{ name, fn }] : [];
  });
}

export function swappableCalls(source, file = "source.ts") {
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`${file}: ${errors[0].message}`);
  return exportedFunctions(program).flatMap(({ name, fn }) => {
    const ids = longestIdRun(fn.params);
    const count = fn.params.length;
    if (ids <= MOST_IDS && count <= MOST_ARGUMENTS) return [];
    return [{ name, ids, count, line: source.slice(0, fn.start).split("\n").length }];
  });
}

async function main() {
  const files = await filesUnder(
    "src",
    (directory) => readdir(path.join(ROOT, directory), { withFileTypes: true }),
    (relative) => /\.tsx?$/.test(relative) && !relative.endsWith(".d.ts"),
  );
  const found = [];
  for (const file of files) {
    const source = await readFile(path.join(ROOT, file), "utf8");
    found.push(...swappableCalls(source, file).map((call) => ({ file, ...call })));
  }
  if (found.length > 0) {
    const lines = found.map(({ file, line, name, ids, count }) => {
      const why = ids > MOST_IDS ? `${ids} plain-string ids in a row` : `${count} arguments`;
      return `- ${file}:${line} ${name} takes ${why}`;
    });
    console.error(
      `id-params:\n${lines.join("\n")}\nTwo ids of one type can change places and still compile. Keep db first and take the rest as one named object: ${"`"}getSeat(db, { shopId, tripId, bookingId })${"`"}.`,
    );
    process.exit(1);
  }
  console.log("id-params: no exported function takes ids or arguments a call can swap");
}

if (import.meta.main) await main();
