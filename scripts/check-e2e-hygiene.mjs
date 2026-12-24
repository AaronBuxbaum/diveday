import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseSync } from "oxc-parser";

import { filesUnder } from "./files-under.mjs";

/**
 * E2E specs may not paper over a race — they must wait for the thing the page
 * itself renders when the awaited work is done.
 *
 * The suite runs with `retries: 0` so a flake fails loudly. The passing form is an auto-retrying
 * `expect(locator)` on content that exists only after the awaited work completed: never a sleep,
 * a loop, or "the network went quiet" (streaming SSR keeps it busy).
 *
 * `include-hidden` and `empty-all` are not about timing: they are locators that report nothing
 * when they find nothing, so a fix that looks right changes nothing.
 *
 * Escape hatch: a line (or the line above it) carrying `diveday:allow-e2e-hygiene <rule>: <why>`
 * passes; the why names the mechanism that makes the wait deterministic.
 */

export const ACKNOWLEDGEMENT = "diveday:allow-e2e-hygiene";

export const rules = [
  {
    id: "sleep",
    pattern: /\.waitForTimeout\s*\(/,
    message:
      "waitForTimeout is a sleep — it encodes a guess about how long the work takes. Wait for the destination's own content with an expect(locator) assertion instead.",
  },
  {
    id: "networkidle",
    pattern: /["'`]networkidle["'`]/,
    message:
      'waiting for "networkidle" is unreliable under streaming SSR (the connection stays busy) and Playwright itself deprecates it. Wait for the specific element the page renders when ready.',
  },
  {
    id: "retries",
    pattern: /\bretries\s*:/,
    message:
      "per-spec retries hide the flake this suite's retries: 0 policy exists to surface. Root-cause the race (see the debug skill) instead of retrying past it.",
  },
  {
    id: "include-hidden",
    pattern: /\bincludeHidden\s*:/,
    message:
      "`includeHidden` on a role query does nothing here: e2e/fixtures.ts wraps getByRole/getByText/getByLabel/getByPlaceholder in `.filter({ visible: true })`, so the option is discarded without a word and the query stays visible-only. That is worse than an error — a fix written with it looks right, passes review, and changes nothing (it cost one CI round on the schedule board's hidden cursor pager). Reach for a hidden element with `page.locator(...)`, which the fixture leaves alone, and give it an attribute to aim at.",
  },
  {
    id: "empty-all",
    pattern: /\.all\s*\(\s*\)/,
    /** Satisfied by a `toHaveCount` on the locator in the lines above: a window, since following the variable would be guessing. */
    precededBy: /toHaveCount\s*\(/,
    window: 6,
    message:
      "an empty `.all()` is silent — it is a no-op loop, not an error, so a loop that finds nothing acts on nothing and reports nothing. Two of these were vacuous passes: `for (const chip of await chipLinks.all()) expect(height).toBeGreaterThanOrEqual(44)` proves exactly as much about zero chips as about ten. It compounds with `getByRole` matching an accessible name by **substring** — a spec waited on a level-3 heading as its arrival gate, the page it was *leaving* carried a row whose name contained it, and the two `.all()` loops after that snapshotted the wrong page, clicked nothing and returned clean. The failure surfaced eleven lines later as a missing element (issue #1111). Prove the list is not empty first — `await expect(locator).not.toHaveCount(0)` — or acknowledge the loop, naming what makes acting on nothing correct.",
  },
  {
    id: "retry-loop",
    pattern:
      /\b(?:for|while)\s*\(\s*(?:let|const|var)?\s*(?:attempts?|retry|retries|retryCount|tries|tryCount)\b/i,
    message:
      "a hand-rolled retry loop is the same hack as retries: — it converts a deterministic failure into an intermittent pass. Find what the loop is racing and wait for it directly.",
  },
  {
    id: "action-race",
    pattern: /\.(?:goto|reload)\s*\(/,
    predicate: submitFollowedByNavigation,
    message:
      "navigating away in the statement straight after submitting a server action races it: the click returns when the request is *sent*, not when the write has landed, so the goto/reload can tear the page down mid-flight and the destination then renders the state from before the save. Wait for what the destination itself shows — `page.waitForURL()` on the action's own `?notice=`/`?created=` redirect, or, for a `useActionState` form that re-renders in place and never redirects, an `expect(locator)` on what the row shows once it has landed. Never a timeout, a retry, or networkidle — and never the field you just filled: an `expect(field).toHaveValue(<what this test typed>)` passes on its first poll whether or not the write landed, so it does not count as the wait here. Both instances that reached CI pointed nowhere near the cause: one closed the destination's stream early and read as a server error, and the other spent the visual shard's whole 210-second budget before failing on an assertion forty lines below, which is exactly how this gets misread as slow CI.",
  },
  {
    id: "pre-hydration-click",
    pattern: /\.click\s*\(/,
    predicate: clickBeforeHydration,
    message:
      'this click follows a navigation that opted out of the fixture\'s hydration wait (`waitUntil: "commit"`), so it can land on the server-rendered page before React owns it, and the press is lost: the flake class of 2026-10-12/13, four specs in 21 runs (code re-review 2026-10-13, item 15). Every other `goto`/`reload`/`waitForURL` on a fixture page returns only once the staff Search trigger says `data-hydrated` (`settleStaffHydration` in e2e/fixtures.ts). Drop the opt-out, or call `settleStaffHydration(page)` before the click, or acknowledge the line when the test is *about* a click beating hydration.',
  },
];

/**
 * The nearest navigation above a click opted out of the fixture's hydration wait with
 * `waitUntil: "commit"`, and nothing between the two waits for React. Every other `page.goto`
 * settles staff hydration itself (`settleStaffHydration`); `domcontentloaded` is not an opt-out.
 */
function clickBeforeHydration(lines, index) {
  const body = testBodyFrom(lines, index);
  for (let at = index - 1; at >= body; at -= 1) {
    const line = lines[at];
    if (isProse(line)) continue;
    if (/data-hydrated|settleStaffHydration\s*\(/.test(line)) return false;
    if (!/\.(?:goto|reload)\s*\(/.test(line)) continue;
    let statement = line;
    for (let end = at + 1; end < lines.length && end - at < 8; end += 1) {
      if (statement.trimEnd().endsWith(";")) break;
      statement += `\n${lines[end]}`;
    }
    return /waitUntil\s*:\s*["'`]commit["'`]/.test(statement);
  }
  return false;
}

/**
 * A submit-shaped click as the **immediately preceding code statement** of a `goto`/`reload`.
 *
 * Immediately preceding: an `expect`, `waitFor` or `waitForURL` between the two clears it.
 * Submit-shaped: excludes `"Copy link"` clicks, which are not races, so the rule never fires on
 * correct code. The label list (quoted string, template literal, or regex, with or without `^`)
 * is drawn from the labels `e2e/` clicks and is not meant to be complete; a client-only "Send"
 * button is a false positive the acknowledgement marker covers.
 */
const SUBMIT_LABEL =
  /name:\s*(?:["'`]|\/\^?)(?:Save|Add|Create|Put it on the board|Confirm|Book|Send|Sign|Publish|Delete|Remove|Update|Submit|Reinstate|Import|Mark|Record|Check in|Apply|Approve|Issue)/;

/** The scanner's trimmed-comment test, so a comment between click and navigation does not hide the race. */
const isProse = (line) => {
  const trimmed = line.trim();
  return (
    !trimmed || trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")
  );
};

/**
 * The whole statement holding a `.click()`, read upward from it. Bounded by the previous
 * statement (a line ending in `;`, a blank line or a comment), not a line count, because the
 * formatter decides how many lines a chain takes. The hard cap guards against a malformed file.
 */
function statementStart(lines, at) {
  let from = at;
  while (from > 0 && at - from < 12) {
    const previous = lines[from - 1];
    if (isProse(previous) || previous.trimEnd().endsWith(";")) break;
    from -= 1;
  }
  return from;
}

function statementAbove(lines, at) {
  return lines.slice(statementStart(lines, at), at + 1).join("\n");
}

/** The subjects whose value the test itself put there: a form control. A row, heading or toast is rendered by the destination, so asserting on it is a real wait. */
const FORM_CONTROL_SUBJECT =
  /getByLabel\s*\(|getByPlaceholder\s*\(|getByRole\s*\(\s*["'`](?:textbox|combobox|checkbox|radio|spinbutton|switch)["'`]|\[name=/;

/** Where the enclosing test body starts, so "earlier" cannot reach a sibling test. */
function testBodyFrom(lines, at) {
  for (let from = at; from >= 0; from -= 1) {
    if (/\b(?:test|it)\s*(?:\.\w+)*\s*\(/.test(lines[from])) return from;
  }
  return 0;
}

const escapeForRegExp = (source) => source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * An assertion that reads a form control back for what this same test typed into it: it passes
 * on its first poll whether or not the write landed, so it satisfies `action-race` while leaving
 * the race. Deliberately the narrow, decidable case: the awaited expression is the same source
 * text passed to `fill` earlier in the body, or, for a checkbox, the same quoted name given to `check`.
 */
function echoesAnEarlierEdit(lines, at) {
  const from = statementStart(lines, at);
  const statement = lines.slice(from, at + 1).join("\n");
  if (!/\bexpect\s*\(/.test(statement) || !FORM_CONTROL_SUBJECT.test(statement)) return false;
  const earlier = lines.slice(testBodyFrom(lines, from), from).join("\n");

  const awaited = statement.match(/toHaveValue\s*\(([^)]*)\)/);
  if (awaited) {
    const argument = awaited[1].trim();
    if (!argument) return false;
    return new RegExp(`\\.fill\\(\\s*${escapeForRegExp(argument)}\\s*\\)`).test(earlier);
  }

  if (/toBeChecked\s*\(/.test(statement)) {
    // Bounded to the chain it opens: a name and a `.check()` far apart are two locators.
    const name = statement.match(/["'`]([^"'`]+)["'`]/);
    if (!name) return false;
    return new RegExp(
      `["'\`]${escapeForRegExp(name[1])}["'\`][^;]{0,200}?\\.(?:check|uncheck|setChecked)\\s*\\(`,
    ).test(earlier);
  }

  return false;
}

function submitFollowedByNavigation(lines, index) {
  let at = index - 1;
  while (at >= 0 && isProse(lines[at])) at -= 1;
  // A round-trip assertion is transparent, like a comment.
  while (at >= 0 && echoesAnEarlierEdit(lines, at)) {
    at = statementStart(lines, at) - 1;
    while (at >= 0 && isProse(lines[at])) at -= 1;
  }
  if (at < 0 || !/\.click\s*\(/.test(lines[at])) return false;
  return SUBMIT_LABEL.test(statementAbove(lines, at));
}

/** Pure scanner: `{ rule, line, text }` per hit; a line acknowledged by the marker (itself or the line above) is skipped. */
export function findHygieneViolations(source) {
  const lines = source.split("\n");
  const violations = [];
  lines.forEach((line, index) => {
    // Comment lines are prose about the pattern, not the pattern.
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
    const acknowledged =
      line.includes(ACKNOWLEDGEMENT) || (index > 0 && lines[index - 1].includes(ACKNOWLEDGEMENT));
    if (acknowledged) return;
    for (const rule of rules) {
      if (!rule.pattern.test(line)) continue;
      // Looks back only: a proof written after the loop has already let it run on nothing.
      if (rule.precededBy) {
        const from = Math.max(0, index - rule.window);
        const before = lines.slice(from, index + 1).join("\n");
        if (rule.precededBy.test(before)) continue;
      }
      // The mirror of `precededBy`: a lookback that creates the hit (`action-race`).
      if (rule.predicate && !rule.predicate(lines, index)) continue;
      violations.push({ rule: rule.id, line: index + 1, text: line.trim() });
    }
  });
  return violations;
}

/**
 * **Quarantine: a proven flake leaves the PR path for at most seven days.**
 *
 * A test tagged `@quarantine` is skipped by every PR and local run (`grepInvert`) and runs nightly
 * (`DIVEDAY_RUN_QUARANTINE=1`). The line carrying the tag, or one of the {@link QUARANTINE_WINDOW}
 * lines above it, says
 *
 *     // diveday:quarantine #1234 until 2026-10-22: <what flakes>
 *
 * with a date at most {@link QUARANTINE_MAX_DAYS} days out; after it the guard fails on every
 * branch. At most {@link QUARANTINE_CAP} tests are quarantined at once. Whether the issue is still
 * open is not read: check:repo opens no network connection.
 */
export const QUARANTINE_MARKER = "diveday:quarantine";
export const QUARANTINE_MAX_DAYS = 7;
export const QUARANTINE_CAP = 3;
const QUARANTINE_WINDOW = 4;
const QUARANTINE_TAG = /@quarantine\b/;
const QUARANTINE_LINE = /diveday:quarantine\s+#(\d+)\s+until\s+(\d{4}-\d{2}-\d{2})/;

const isCommentLine = (line) => {
  const trimmed = line.trim();
  return trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*");
};

/** Every `@quarantine` tag in a spec, with the issue and expiry its marker names (or nulls). */
export function findQuarantines(source) {
  const lines = source.split("\n");
  const found = [];
  lines.forEach((line, index) => {
    if (isCommentLine(line) || !QUARANTINE_TAG.test(line)) return;
    let marker = null;
    for (let at = index; at >= Math.max(0, index - QUARANTINE_WINDOW); at -= 1) {
      if (lines[at].includes(QUARANTINE_MARKER)) {
        marker = lines[at];
        break;
      }
    }
    const parsed = marker?.match(QUARANTINE_LINE);
    found.push({
      line: index + 1,
      issue: parsed ? Number(parsed[1]) : null,
      until: parsed ? parsed[2] : null,
    });
  });
  return found;
}

/** `YYYY-MM-DD` plus `days`, in UTC. */
function addDays(day, days) {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** The problems with a set of quarantines (`[{ file, line, issue, until }]`) on `today` (`YYYY-MM-DD`, an argument, not a clock read). */
export function auditQuarantines(quarantines, today) {
  const problems = [];
  const latest = addDays(today, QUARANTINE_MAX_DAYS);
  for (const { file, line, issue, until } of quarantines) {
    const where = `${file}:${line}`;
    if (issue === null || until === null) {
      problems.push(
        `${where} [quarantine]: @quarantine needs \`// ${QUARANTINE_MARKER} #<open issue> until <YYYY-MM-DD>: <what flakes>\` on the tag's line or the ${QUARANTINE_WINDOW} above it.`,
      );
    } else if (until < today) {
      problems.push(
        `${where} [quarantine]: the quarantine for #${issue} expired on ${until}. Fix the flake and drop the tag; a quarantine is never renewed by moving the date.`,
      );
    } else if (until > latest) {
      problems.push(
        `${where} [quarantine]: expiry ${until} is more than ${QUARANTINE_MAX_DAYS} days out (latest ${latest}) for #${issue}.`,
      );
    }
  }
  if (quarantines.length > QUARANTINE_CAP) {
    problems.push(
      `${quarantines.length} tests are quarantined; at most ${QUARANTINE_CAP} may be at once. Fix one before quarantining another.`,
    );
  }
  return problems;
}

/**
 * **Copy retyped as English, refused** (`.claude/rules/e2e.md`): a locator literal that exactly
 * one en-US key holds. A value several keys hold, or one with arguments or tags, passes. A
 * placeholder is an example, often seed data, so its key counts for `getByPlaceholder` alone.
 */
export const COPY_LITERAL_RULE = "copy-literal";

/** Calls whose first argument is the text looked for. */
const TEXT_CALLS = new Set([
  "getByText",
  "getByLabel",
  "getByPlaceholder",
  "getByTitle",
  "getByAltText",
  "toContainText",
  "toHaveText",
  "toHaveTitle",
  "toHaveAccessibleName",
  "toHaveAccessibleDescription",
]);

/** Calls that take the text in an options object: `method -> [argument index, property names]`. */
const OPTION_CALLS = new Map([
  ["getByRole", [1, ["name"]]],
  ["filter", [0, ["hasText", "hasNotText"]]],
  ["locator", [1, ["hasText", "hasNotText"]]],
  ["selectOption", [0, ["label"]]],
]);

export function copyKeys({ diver, staff }) {
  const keys = new Map();
  const add = (translator, node, key) => {
    if (typeof node === "string") {
      if (/[{<]/.test(node) || !/\p{L}{2}/u.test(node)) return;
      if (!keys.has(node)) keys.set(node, []);
      keys.get(node).push({ translator, key });
      return;
    }
    for (const [name, child] of Object.entries(node)) {
      add(translator, child, key ? `${key}.${name}` : name);
    }
  };
  add("diver", diver, "");
  add("staff", staff, "");
  return keys;
}

/** The en-US bundles, composed as `src/i18n/messages.ts` and `staff/index.ts` compose them. */
export async function loadCopyKeys(root = process.cwd()) {
  const base = path.join(root, "src/i18n/locales/en-US");
  const read = async (file) => JSON.parse(await readFile(path.join(base, file), "utf8"));
  const sections = async (directory) =>
    Object.fromEntries(
      await Promise.all(
        (await readdir(path.join(base, directory)))
          .filter((name) => name.endsWith(".json"))
          .sort()
          .map(async (name) => [name.slice(0, -5), await read(`${directory}/${name}`)]),
      ),
    );
  const words = await read("words.json");
  return copyKeys({
    diver: { ...(await read("diver.json")), ...(await sections("content")), words },
    staff: { ...(await sections("staff")), words },
  });
}

function* literalsIn(node) {
  if (!node) return;
  if (node.type === "Literal" && typeof node.value === "string") {
    yield { node, text: node.value };
  } else if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    yield { node, text: node.quasis[0].value.cooked };
  } else if (node.type === "ArrayExpression") {
    for (const element of node.elements) yield* literalsIn(element);
  } else if (node.type === "ConditionalExpression") {
    yield* literalsIn(node.consequent);
    yield* literalsIn(node.alternate);
  } else if (node.type === "LogicalExpression") {
    yield* literalsIn(node.left);
    yield* literalsIn(node.right);
  }
}

function* locatorArguments(call) {
  const method = call.callee?.property?.name;
  if (TEXT_CALLS.has(method)) {
    yield call.arguments[0];
    return;
  }
  const options = OPTION_CALLS.get(method);
  if (!options) return;
  const [index, names] = options;
  for (const property of call.arguments[index]?.properties ?? []) {
    if (names.includes(property.key?.name)) yield property.value;
  }
}

export function findLocatorLiterals(file, source) {
  const found = [];
  const visit = (node) => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (!node || typeof node.type !== "string") return;
    if (node.type === "CallExpression") {
      for (const argument of locatorArguments(node)) {
        for (const { node: literal, text } of literalsIn(argument)) {
          const line = source.slice(0, literal.start).split("\n").length;
          const method = node.callee.property.name;
          found.push({ start: literal.start, end: literal.end, line, text, method });
        }
      }
    }
    for (const value of Object.values(node)) {
      if (typeof value === "object") visit(value);
    }
  };
  visit(parseSync(file, source).program);
  return found.sort((a, b) => a.start - b.start);
}

export const keyFits = ({ key }, method) =>
  method === "getByPlaceholder" || !/placeholder/i.test(key);

/** Each locator literal one bundle key already holds: `[{ line, text, translator, key }]`. */
export function findCopyLiterals(file, source, keys) {
  const lines = source.split("\n");
  const marker = `${ACKNOWLEDGEMENT} ${COPY_LITERAL_RULE}:`;
  return findLocatorLiterals(file, source).flatMap(({ line, text, method }) => {
    const held = keys.get(text);
    if (held?.length !== 1 || !keyFits(held[0], method)) return [];
    if (lines[line - 1].includes(marker) || lines[line - 2]?.includes(marker)) return [];
    return [{ line, text, ...held[0] }];
  });
}

export function auditCopyLiterals(counts) {
  return [...counts].map(
    ([file, hits]) =>
      `${file} [${COPY_LITERAL_RULE}]: ${hits.length} locator literals retype bundle copy:\n${hits.map((hit) => `    ${hit.line}: ${JSON.stringify(hit.text)} is ${hit.translator}(${JSON.stringify(hit.key)})`).join("\n")}\n    Read it from the bundle by that key (.claude/rules/e2e.md).`,
  );
}

/**
 * **Long English sentences in locators, refused.**
 *
 * A string literal of {@link LONG_LITERAL} or more characters passed to `getByText` or
 * `toContainText` breaks on every rewording. Find the element by role and accessible name, or
 * read the sentence from its message bundle (`.claude/rules/e2e.md`). Interpolations in a
 * template literal do not count toward its length.
 */
export const LONG_LITERAL = 40;
const LITERAL_CALL = /\b(?:getByText|toContainText)\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;

/** Each long literal passed to getByText/toContainText: `[{ line, text }]`. */
export function findLongLiterals(source) {
  const hits = [];
  const lines = source.split("\n");
  for (const match of source.matchAll(LITERAL_CALL)) {
    const text = match[1] === "`" ? match[2].replace(/\$\{[^}]*\}/g, "") : match[2];
    if (text.length < LONG_LITERAL) continue;
    const line = source.slice(0, match.index).split("\n").length;
    if (isCommentLine(lines[line - 1])) continue;
    hits.push({ line, text: match[2] });
  }
  return hits;
}

/** One failure per file holding a long literal (`Map<file, hits>`). */
export function auditLongLiterals(counts) {
  return [...counts].map(
    ([file, hits]) =>
      `${file} [long-literal]: ${hits.length} getByText/toContainText literals of ${LONG_LITERAL}+ characters:\n${hits.map((hit) => `    ${hit.line}: ${hit.text}`).join("\n")}\n    Find it by role and name, or read the sentence from its message bundle (.claude/rules/e2e.md).`,
  );
}

async function walk(relativeDirectory) {
  return filesUnder(
    relativeDirectory,
    (directory) => readdir(path.join(process.cwd(), directory), { withFileTypes: true }),
    (_relativePath, entry) => /\.tsx?$/.test(entry.name),
  );
}

async function main() {
  const root = process.cwd();
  const problems = [];
  const quarantines = [];
  const literals = new Map();
  const sentences = new Map();
  const keys = await loadCopyKeys(root);
  for (const file of await walk("e2e")) {
    const contents = await readFile(path.join(root, file), "utf8");
    for (const violation of findHygieneViolations(contents)) {
      const rule = rules.find((r) => r.id === violation.rule);
      problems.push(
        `${file}:${violation.line} [${violation.rule}]: ${violation.text}\n    ${rule.message}`,
      );
    }
    for (const quarantine of findQuarantines(contents)) quarantines.push({ file, ...quarantine });
    const retyped = findCopyLiterals(file, contents, keys);
    if (retyped.length > 0) literals.set(file, retyped);
    const long = findLongLiterals(contents);
    if (long.length > 0) sentences.set(file, long);
  }

  const today = new Date().toISOString().slice(0, 10);
  const policy = [
    ...auditQuarantines(quarantines, today),
    ...auditCopyLiterals(literals),
    ...auditLongLiterals(sentences),
  ];

  if (problems.length > 0 || policy.length > 0) {
    console.error(
      `E2E hygiene violations:\n${[...problems, ...policy].map((p) => `- ${p}`).join("\n")}`,
    );
    if (problems.length > 0) {
      console.error(
        `A timing guess is never the fix — wait for what the page renders when the work is done (debug skill: "A flake is a bug"). If a line is genuinely deterministic, acknowledge it with \`${ACKNOWLEDGEMENT} <rule>: <why>\` naming the mechanism.`,
      );
    }
    process.exit(1);
  }

  console.log(
    `e2e-hygiene: no sleeps, networkidle waits, or retry shims in e2e/; ${quarantines.length}/${QUARANTINE_CAP} quarantined; no retyped copy or long literals in locators`,
  );
}

if (import.meta.main) await main();
