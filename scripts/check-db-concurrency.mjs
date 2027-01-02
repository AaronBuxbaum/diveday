import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { createScanner, LanguageVariant, SyntaxKind } from "typescript/ast";
import { repoFiles } from "./source-tree.mjs";

/**
 * A function that can receive a database **transaction** may not fan its
 * queries out with `Promise.all`.
 *
 * A drizzle transaction is one checked-out `pg` client: concurrent queries queue behind each
 * other, and `pg` deprecates the call (removed in pg@9, where it becomes an error on a booking).
 *
 * The rule is narrow on purpose. A function that only receives `AppDb` runs on the pool, where
 * the fan-out is real; the hazard is a function that can receive a transaction, meaning a
 * parameter typed `DbExecutor` or `AppTransaction`, or a `.transaction(` callback. The fix is `queryAll`
 * (`src/db/platform/query-helpers.ts`), which asks the executor and fans out only when that is real.
 *
 * Token-accurate: this walks TypeScript's own scanner, so a `Promise.all` in a string, comment or
 * template literal is no match. A closure nested in a transaction-taking function inherits the
 * rule, because closing over `tx` is the shape that reintroduced this.
 *
 * ## If a TypeScript upgrade just broke this
 *
 * The scanner comes from `typescript/ast`, which TypeScript 7 may move in a major; that
 * risk was accepted (amendment on `docs/architecture/decisions/20260718-typescript7-next-preview.md`)
 * because the failure is loud: the check throws or its tests go red. Two names are load-bearing:
 * the end-of-file token is `SyntaxKind.EndOfFile` (the old name reads `undefined` and the loop
 * hangs), and the scanner emits trivia tokens. The migration target is `typescript/sync`'s
 * `Program`/`Project`; measure first, it builds a program per run.
 *
 * @guard db-concurrency
 * @rule db
 */

const ROOT = process.cwd();
const GUARDED_ROOTS = ["src/db", "src/features"];
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx"]);

/** The two ways a signature says "this may be a transaction". */
const TRANSACTION_TYPES = new Set(["DbExecutor", "AppTransaction"]);
/** The two ways to fan out. `Promise.race`/`any` are not this hazard: they still queue, but nothing here uses them and a rule nobody can violate is noise. */
const FAN_OUT_MEMBERS = new Set(["all", "allSettled"]);

/** `src/db/platform/query-helpers.ts` is where `queryAll` decides this, so it is where the fan-out lives. */
const ALLOWED_FILES = new Set([path.normalize("src/db/platform/query-helpers.ts")]);

const isSource = (name) => SOURCE_EXTENSIONS.has(path.extname(name));

const MEMBER_ACCESS = new Set([SyntaxKind.DotToken, SyntaxKind.QuestionDotToken]);

function opensTransaction(tokens, open) {
  let at = open - 1;
  let angles = 0;
  while (at >= 0 && (angles > 0 || tokens[at].kind === SyntaxKind.GreaterThanToken)) {
    if (tokens[at].kind === SyntaxKind.GreaterThanToken) angles += 1;
    else if (tokens[at].kind === SyntaxKind.LessThanToken) angles -= 1;
    at -= 1;
  }
  return tokens[at]?.text === "transaction" && MEMBER_ACCESS.has(tokens[at - 1]?.kind);
}

/**
 * Every `Promise.all`/`allSettled` reachable from a parameter that can be a transaction or written
 * in a `.transaction(` call, as `{ line, text }`. State: which paren groups have seen a transaction type, whether the next `{`
 * is a transaction-taking body, and a stack of brace frames that inherit the flag downward.
 */
export function findTransactionFanOut(contents, { jsx = false } = {}) {
  const scanner = createScanner(false);
  scanner.setText(contents);
  scanner.setLanguageVariant(jsx ? LanguageVariant.JSX : LanguageVariant.Standard);

  // Trivia is dropped so `Promise` and `.all` still match across a formatter line break.
  const tokens = [];
  /**
   * Brace depth, and the depths at which an unfinished template substitution awaits its `}`.
   *
   * A bare `scan()` loop gets template literals wrong: after `` `a ${x}` `` the closing backtick
   * opens a phantom template that swallows code up to the next backtick, misattributing every
   * brace after it, so a real fan-out can go unreported. `reScanTemplateToken(false)` is how
   * TypeScript's parser continues: at the `}` closing a substitution, re-read it as a
   * `TemplateMiddle` or `TemplateTail`, both dropped like the head.
   */
  let braceDepth = 0;
  const templateBraces = [];
  // `EndOfFileToken` reads `undefined` in TypeScript 7 and the loop would never end.
  // A bare scanner reads `/` as division and stops advancing on the `#` of a regex like `/^#?\d+$/`:
  // where a value cannot end, re-read `/` as a regex, as the parser does.
  const endsValue = new Set([
    SyntaxKind.Identifier,
    SyntaxKind.NumericLiteral,
    SyntaxKind.BigIntLiteral,
    SyntaxKind.StringLiteral,
    SyntaxKind.RegularExpressionLiteral,
    SyntaxKind.NoSubstitutionTemplateLiteral,
    SyntaxKind.TemplateTail,
    SyntaxKind.CloseParenToken,
    SyntaxKind.CloseBracketToken,
    SyntaxKind.CloseBraceToken,
  ]);
  /** @type {SyntaxKind | undefined} */
  let previous;
  let lastStart = -1;
  for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) {
    if (
      (kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) &&
      (previous === undefined || !endsValue.has(previous))
    ) {
      kind = scanner.reScanSlashToken();
    }
    const start = scanner.getTokenStart();
    if (
      start <= lastStart &&
      kind !== SyntaxKind.TemplateMiddle &&
      kind !== SyntaxKind.TemplateTail
    ) {
      throw new Error(`the scanner stopped advancing at offset ${start}`);
    }
    lastStart = start;
    if (kind < SyntaxKind.FirstTriviaToken || kind > SyntaxKind.LastTriviaToken) previous = kind;
    if (kind === SyntaxKind.OpenBraceToken) {
      braceDepth += 1;
    } else if (kind === SyntaxKind.CloseBraceToken) {
      if (templateBraces[templateBraces.length - 1] === braceDepth) {
        kind = scanner.reScanTemplateToken(false);
        if (kind === SyntaxKind.TemplateTail) templateBraces.pop();
        continue;
      }
      braceDepth -= 1;
    }
    if (kind === SyntaxKind.TemplateHead) {
      templateBraces.push(braceDepth);
      continue;
    }
    if (kind >= SyntaxKind.FirstTriviaToken && kind <= SyntaxKind.LastTriviaToken) continue;
    tokens.push({ kind, text: scanner.getTokenText(), start: scanner.getTokenStart() });
  }

  const lines = contents.split("\n");
  const lineStarts = [0];
  for (const line of lines) lineStarts.push(lineStarts[lineStarts.length - 1] + line.length + 1);
  const lineOf = (position) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (lineStarts[middle] <= position) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };

  /** One entry per open `(`: whether it named a transaction type, and whether it opens `.transaction(`. */
  const parenGroups = [];
  /** Set when a transaction-taking parameter list just closed, so the body brace can claim it. */
  let armed = false;
  /**
   * Depth of `<…>` seen since the parameter list closed, i.e. inside the return type. Without it a
   * `{` in `Promise<{ slug: string }>` disarms the function before its body opens.
   *
   * A bare type-literal return (`): { a: string } {`) is still missed: telling it from a body `{`
   * needs a real parser. The guard's tests record that residue.
   */
  let returnTypeAngles = 0;
  /** Brace frames, outermost first. The file itself is not a transaction. */
  const frames = [false];
  const inTransaction = () =>
    frames[frames.length - 1] || parenGroups.some((group) => group.transaction);

  const findings = [];
  for (const [index, token] of tokens.entries()) {
    switch (token.kind) {
      case SyntaxKind.OpenParenToken:
        parenGroups.push({ typed: false, transaction: opensTransaction(tokens, index) });
        break;
      case SyntaxKind.CloseParenToken:
        if (parenGroups.pop()?.typed) {
          armed = true;
          returnTypeAngles = 0;
        }
        break;
      case SyntaxKind.LessThanToken:
        if (armed) returnTypeAngles += 1;
        break;
      case SyntaxKind.GreaterThanToken:
        if (armed && returnTypeAngles > 0) returnTypeAngles -= 1;
        break;
      case SyntaxKind.OpenBraceToken:
        // A `{` inside the return type's `<…>` is a type literal, not the body; it must not spend `armed`.
        if (armed && returnTypeAngles > 0) {
          frames.push(inTransaction());
          break;
        }
        frames.push(armed || inTransaction());
        armed = false;
        break;
      case SyntaxKind.CloseBraceToken:
        if (frames.length > 1) frames.pop();
        // A `}` also ends a type alias or interface body, unless still inside the return type's `<…>`.
        if (!(armed && returnTypeAngles > 0)) armed = false;
        break;
      case SyntaxKind.SemicolonToken:
        // An overload signature or interface method: bodyless. Not inside the return type's `<…>`, where `;` separates type-literal members.
        if (!(armed && returnTypeAngles > 0)) armed = false;
        break;
      default:
        break;
    }

    if (token.kind !== SyntaxKind.Identifier) continue;
    if (parenGroups.length > 0 && TRANSACTION_TYPES.has(token.text)) {
      parenGroups[parenGroups.length - 1].typed = true;
    }
    if (token.text !== "Promise" || !inTransaction()) continue;
    if (tokens[index + 1]?.kind !== SyntaxKind.DotToken) continue;
    if (!FAN_OUT_MEMBERS.has(tokens[index + 2]?.text ?? "")) continue;
    const line = lineOf(token.start);
    const text = (lines[line - 1] ?? "").trim();
    findings.push({ line, text });
  }

  return findings;
}

/**
 * **The `shops` and `people` rows are locked `for no key update`, not `for update`.**
 *
 * Inserts into child tables take `FOR KEY SHARE` on the parent shop or person row until commit.
 * `FOR UPDATE` conflicts with that, queueing every booking and roll-call tap behind it and
 * deadlocking a transaction that inserted a child then upgrades; `FOR NO KEY UPDATE` does not.
 *
 * A statement that must exclude key-share holders (it deletes the row or changes its key) says
 * `diveday:allow-update-lock: <why>` inside it. Returns `{ line, text }` for each unexplained
 * `.for("update")`.
 */
const PARENT_FROM = /\.from\((shops|people|peopleWithRemoved)\)/g;
const UPDATE_LOCK = /\.for\(\s*"update"/;
const UPDATE_LOCK_REASON = /diveday:allow-update-lock:[ \t]*\S/;

export function findParentUpdateLocks(contents) {
  const lineOf = (position) => contents.slice(0, position).split("\n").length;
  const lines = contents.split("\n");
  const findings = [];
  for (const match of contents.matchAll(PARENT_FROM)) {
    const end = contents.indexOf(";", match.index);
    const statement = contents.slice(match.index, end === -1 ? undefined : end);
    const lock = UPDATE_LOCK.exec(statement);
    if (!lock) continue;
    // The reason may sit anywhere in the statement, so read back to the previous statement's end.
    const start = contents.lastIndexOf(";", match.index) + 1;
    if (UPDATE_LOCK_REASON.test(contents.slice(start, match.index + statement.length))) continue;
    const line = lineOf(match.index + lock.index);
    findings.push({ line, text: (lines[line - 1] ?? "").trim() });
  }
  return findings;
}

/**
 * **A real-Postgres suite lives in a `*.postgres.test.ts` file, or it runs nowhere.**
 *
 * `describePostgres` (`src/test/postgres.ts`) skips unless `DIVEDAY_TEST_POSTGRES_URL` names a
 * server, and only CI's `real-postgres` job sets it, for `*.postgres.test.ts` files. A block in
 * any other file skips in the unit shards and is never selected: green and inert.
 *
 * Returns `{ line, text }` for each use of either name outside that glob; `src/test/postgres.ts`
 * defines them and is the one other file allowed to.
 */
export const REAL_SERVER_SUITE =
  /^src\/(?:db(?:\/[^/]+)?|features\/[^/]+(?:\/[^/]+)?)\/[^/]+\.postgres\.test\.ts$/;
const REAL_SERVER_NAMES = /\b(describePostgres|postgresTestDb)\b/;
const REAL_SERVER_HOME = "src/test/postgres.ts";
// The real action race is listed explicitly in the real-postgres CI job.
const REAL_SERVER_ACTION =
  "src/app/shop/[shopSlug]/divers/[personId]/erasure-race.postgres.test.ts";

export function findMisplacedRealServerSuites(file, contents) {
  const normalized = file.split(path.sep).join("/");
  if (
    normalized === REAL_SERVER_HOME ||
    normalized === REAL_SERVER_ACTION ||
    REAL_SERVER_SUITE.test(normalized)
  )
    return [];
  const findings = [];
  for (const [index, raw] of contents.split("\n").entries()) {
    const text = raw.trim();
    if (text.startsWith("//") || text.startsWith("*") || text.startsWith("/*")) continue;
    if (REAL_SERVER_NAMES.test(text)) findings.push({ line: index + 1, text });
  }
  return findings;
}

async function main() {
  const violations = [];
  for (const root of GUARDED_ROOTS) {
    for (const file of await repoFiles(ROOT, root, isSource)) {
      if (ALLOWED_FILES.has(path.normalize(file))) continue;
      const contents = await readFile(path.join(ROOT, file), "utf8");
      if (!contents.includes("Promise.all")) continue;
      const jsx = path.extname(file) === ".tsx";
      for (const finding of findTransactionFanOut(contents, { jsx })) {
        violations.push(`${file}:${finding.line}: ${finding.text}`);
      }
    }
  }

  const parentLocks = [];
  for (const root of [...GUARDED_ROOTS, "src/lib"]) {
    for (const file of await repoFiles(ROOT, root, isSource)) {
      if (file.endsWith(".test.ts")) continue;
      const contents = await readFile(path.join(ROOT, file), "utf8");
      if (!UPDATE_LOCK.test(contents)) continue;
      for (const finding of findParentUpdateLocks(contents)) {
        parentLocks.push(`${file}:${finding.line}: ${finding.text}`);
      }
    }
  }
  if (parentLocks.length > 0) {
    console.error(
      `A shops or people row locked for update:\n${parentLocks.map((v) => `- ${v}`).join("\n")}`,
    );
    console.error(
      'Every insert naming that row holds FOR KEY SHARE on it, which FOR UPDATE waits on and can deadlock with. Take .for("no key update"): it still serializes with itself. If the statement deletes the row or changes its key, say so inside it: `diveday:allow-update-lock: <why>`.',
    );
  }

  const misplaced = [];
  for (const file of await repoFiles(ROOT, "src", isSource)) {
    const contents = await readFile(path.join(ROOT, file), "utf8");
    if (!REAL_SERVER_NAMES.test(contents)) continue;
    for (const finding of findMisplacedRealServerSuites(file, contents)) {
      misplaced.push(`${file}:${finding.line}: ${finding.text}`);
    }
  }
  if (misplaced.length > 0) {
    console.error(
      `A real-Postgres suite outside the database or feature-module PostgreSQL globs:\n${misplaced.map((v) => `- ${v}`).join("\n")}`,
    );
    console.error(
      "describePostgres skips without DIVEDAY_TEST_POSTGRES_URL, and CI's real-postgres job runs db and feature suites plus its explicitly listed action race, so this suite runs nowhere. Move it into a <module>.postgres.test.ts file beside the module.",
    );
  }

  if (violations.length > 0) {
    console.error(
      `Concurrent queries on a database transaction:\n${violations.map((v) => `- ${v}`).join("\n")}`,
    );
    console.error(
      "A transaction is one checked-out pg client, so this fan-out is not parallel — pg queues it and warns that pg@9 will refuse it (issue #517, then the 2026-08-14 counter check-in).",
    );
    console.error(
      "Use `queryAll(db, [...])` from src/db/platform/query-helpers.ts, which fans out on the pool and runs sequentially in a transaction — do not serialize a hot roster read by hand.",
    );
    console.error(
      "A Promise.all over something else (HTTP, hashing) belongs in a function that takes no executor.",
    );
  }
  if (violations.length > 0 || misplaced.length > 0 || parentLocks.length > 0) process.exit(1);

  console.log(
    "db-concurrency: no Promise.all over queries on a transaction executor; no shops or people row locked for update unexplained; every real-Postgres suite is a *.postgres.test.ts",
  );
}

if (import.meta.main) await main();
