import path from "node:path";
import process from "node:process";
import { SyntaxKind } from "typescript/unstable/ast";
import { API, SignatureKind } from "typescript/unstable/sync";

/** A database query or promise that nothing awaits, returns, holds or marks `void` is refused.
 *
 * @guard floating-promises
 * @rule db
 */

const ROOT = process.cwd();
const PROJECTS = ["tsconfig.json", "src/worker/tsconfig.json"];
const QUERY = "query";
const PROMISE = "promise";
const TEST_FILE = /\.test\.[cm]?tsx?$/;
const LIST_METHODS = new Set(["map", "flatMap"]);

const WRAPPERS = new Set([
  SyntaxKind.ParenthesizedExpression,
  SyntaxKind.AsExpression,
  SyntaxKind.SatisfiesExpression,
  SyntaxKind.NonNullExpression,
  SyntaxKind.TypeAssertionExpression,
]);
const SPLITTERS = new Set([
  SyntaxKind.CommaToken,
  SyntaxKind.AmpersandAmpersandToken,
  SyntaxKind.BarBarToken,
  SyntaxKind.QuestionQuestionToken,
]);

function isAssignment({ operatorToken }) {
  return (
    operatorToken.kind >= SyntaxKind.FirstAssignment &&
    operatorToken.kind <= SyntaxKind.LastAssignment
  );
}

function methodOf({ kind, expression }) {
  return kind === SyntaxKind.CallExpression &&
    expression.kind === SyntaxKind.PropertyAccessExpression
    ? expression.name.text
    : undefined;
}

/** Awaiting a list waits for none of its members. */
function isList(expression) {
  return (
    expression.kind === SyntaxKind.ArrayLiteralExpression || LIST_METHODS.has(methodOf(expression))
  );
}

/** A matcher is never a query, and queries are all a test file is held to. */
function isAssertion(expression) {
  let root = expression;
  while (root.expression) root = root.expression;
  return root.text === "expect";
}

/** The expressions whose values a statement drops. */
function dropped(expression, voided = false) {
  if (WRAPPERS.has(expression.kind)) return dropped(expression.expression, voided);
  if (expression.kind === SyntaxKind.VoidExpression) return dropped(expression.expression, true);
  if (expression.kind === SyntaxKind.AwaitExpression)
    return isList(expression.expression) ? [{ node: expression.expression, voided }] : [];
  if (expression.kind === SyntaxKind.ConditionalExpression)
    return [...dropped(expression.whenTrue, voided), ...dropped(expression.whenFalse, voided)];
  if (expression.kind === SyntaxKind.BinaryExpression) {
    if (isAssignment(expression)) return [];
    if (SPLITTERS.has(expression.operatorToken.kind))
      return [...dropped(expression.left, voided), ...dropped(expression.right, voided)];
  }
  return [{ node: expression, voided }];
}

function candidatesIn(sourceFile, isTest) {
  const found = [];
  const visit = (node) => {
    if (node.kind === SyntaxKind.ExpressionStatement && !(isTest && isAssertion(node.expression)))
      found.push(...dropped(node.expression));
    if (methodOf(node) === "forEach" && node.arguments[0])
      found.push({ node: node.arguments[0], callback: true });
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return found;
}

/** `query` for a Drizzle builder, which runs only when awaited; `promise` for other thenables. */
function thenableKinds(checker) {
  const seen = new Map();
  const worst = (kinds) => (kinds.includes(QUERY) ? QUERY : kinds.find(Boolean));
  const kindOf = (type) => {
    if (!type) return undefined;
    if (seen.has(type.id)) return seen.get(type.id);
    seen.set(type.id, undefined);
    let kind;
    if (type.isUnionType()) kind = worst(type.getTypes().map(kindOf));
    else if (checker.isArrayType(type) || type.isTupleType())
      kind = worst(checker.getTypeArguments(type).map(kindOf));
    else {
      const then = checker.getPropertyOfType(type, "then");
      if (then)
        kind = then.declarations.some(({ path: file }) => file.includes("/drizzle-orm/"))
          ? QUERY
          : PROMISE;
    }
    seen.set(type.id, kind);
    return kind;
  };
  return kindOf;
}

function refusals({ program, checker }, root, checked) {
  const kindOf = thenableKinds(checker);
  const found = [];
  for (const file of program.getSourceFileNames()) {
    const relative = path.relative(root, file);
    if (checked.has(relative) || /^\.\.|node_modules|^\.next|\.d\.m?ts$/.test(relative)) continue;
    checked.add(relative);
    const sourceFile = program.getSourceFile(file);
    const isTest = TEST_FILE.test(relative);
    const candidates = candidatesIn(sourceFile, isTest);
    if (candidates.length === 0) continue;
    const types = checker.getTypeAtLocation(candidates.map(({ node }) => node));
    for (const [index, { node, voided, callback }] of candidates.entries()) {
      const type = types[index];
      const kind = callback
        ? type &&
          checker
            .getSignaturesOfType(type, SignatureKind.Call)
            .map((signature) => kindOf(checker.getReturnTypeOfSignature(signature)))
            .find(Boolean)
        : kindOf(type);
      if (!kind || (kind !== QUERY && (voided || isTest))) continue;
      const line = sourceFile.text.slice(0, node.getStart(sourceFile)).split("\n").length;
      const text = sourceFile.text.split("\n")[line - 1].trim();
      found.push({ file: relative.split(path.sep).join("/"), line, kind, text });
    }
  }
  return found;
}

export function floatingPromises(root, projects = PROJECTS) {
  const configs = projects.map((project) => path.join(root, project));
  const api = new API({ cwd: root });
  try {
    const snapshot = api.updateSnapshot({ openProjects: configs });
    const checked = new Set();
    return configs.flatMap((config) => {
      const project = snapshot.getProject(config);
      if (!project) throw new Error(`floating-promises: TypeScript did not open ${config}`);
      return refusals(project, root, checked);
    });
  } finally {
    api.close();
  }
}

function main() {
  const found = floatingPromises(ROOT);
  if (found.length > 0) {
    const lines = found.map(({ file, line, kind, text }) => `- ${file}:${line} (${kind}) ${text}`);
    console.error(
      `floating-promises:\n${lines.join("\n")}\nNothing waits for these. Await or return them. A query is lazy, so one nothing awaits never runs, and ${"`"}void${"`"} does not run it either. A promise you mean to leave running takes ${"`"}void${"`"} in front.`,
    );
    process.exit(1);
  }
  console.log("floating-promises: every query and promise is awaited, held or marked void");
}

if (import.meta.main) main();
