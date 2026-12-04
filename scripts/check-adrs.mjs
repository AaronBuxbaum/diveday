// Every ADR is well-formed and a new one is short.
//
// The word cap: an ADR is read whole by every session a skill or a link sends to it, at about
// 1.3k tokens for the corpus average. The 20 written between 2026-10-01 and 2026-10-10 averaged
// 1,021 words (the longest 1,918), because the incident narrative, the measurements and the
// rejected drafts went in with the decision. Those belong in the PR, an issue or `docs/`, linked
// from Context. So an ADR whose id is dated after CAP_FROM may hold at most WORD_CAP words,
// HTML comments not counted; the older corpus is left as it is.
//
// The quotes: a fenced block opening with a `// <path>:<line>` header must match the source it
// cites (`quoteProblems`), so a code line an ADR quotes cannot silently rot (issue #1738).

import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** Ids dated after this day are capped. */
export const CAP_FROM = "20261010";
export const WORD_CAP = 500;

/**
 * Runtime dependencies that need no ADR of their own: `react-dom` is half of React, which
 * ADR 0001 already settles, and `@vercel/speed-insights` is a one-line measurement beacon beside
 * `@vercel/analytics`. Exactly these two; anything else new needs a decision on file (AGENTS.md:
 * "New runtime dependency → ADR").
 */
export const DEPENDENCY_EXEMPT = ["@vercel/speed-insights", "react-dom"];

/**
 * Dependency names (of `names`) that appear in none of the `adrTexts`. A plain substring test, as
 * the rule is worded: `next` is found in any ADR that says `next-intl`, so a short name is a weak
 * signal, but a name no ADR contains at all is a dependency nobody decided on.
 */
export function undocumentedDependencies(names, adrTexts) {
  return names.filter(
    (name) => !DEPENDENCY_EXEMPT.includes(name) && !adrTexts.some((text) => text.includes(name)),
  );
}

/**
 * Packages pinned to one exact version on purpose, each with the ADR or decision that says why.
 * Every other dependency takes a caret range; one of these drifting to a range is a decision
 * quietly reversed, so `exactPinProblems` refuses it.
 */
export const EXACT_PINS = {
  "fast-check": "docs/architecture/decisions/20261122-property-tests-with-fast-check.md",
  "drizzle-orm": "docs/product/human-decisions/H-20261025-ga-migration-budget-pre.md",
  "drizzle-kit": "docs/product/human-decisions/H-20261025-ga-migration-budget-pre.md",
};

/** One problem per `EXACT_PINS` entry package.json no longer names at one exact version. */
export function exactPinProblems(packageJson, pins = EXACT_PINS) {
  const all = { ...packageJson.dependencies, ...packageJson.devDependencies };
  return Object.entries(pins).flatMap(([name, why]) => {
    const range = all[name];
    if (range === undefined) {
      return [
        `package.json: ${name} is in EXACT_PINS but not a dependency; remove it from scripts/check-adrs.mjs`,
      ];
    }
    return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(range)
      ? []
      : [
          `package.json: ${name} is "${range}", but it is pinned exactly on purpose (${why}); write one version, no ^ or ~`,
        ];
  });
}

const historicalId = /^\d{4}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const parallelId = /^\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const validStatuses = new Set(["Proposed", "Accepted", "Deprecated", "Superseded"]);
const requiredSections = ["Context", "Decision", "Alternatives considered", "Consequences"];

/** Words in an ADR as a reader meets them: HTML comments are guidance, not the record. */
export function adrWords(contents) {
  const text = contents.replace(/<!--[\s\S]*?-->/g, " ").trim();
  return text ? text.split(/\s+/).length : 0;
}

/** Whether `id` is new enough to be held to the cap. */
export function isCapped(id) {
  return parallelId.test(id) && id.slice(0, 8) > CAP_FROM;
}

/** Every problem with one ADR file, as `filename: …` strings, and the id duplicates key on. */
export function adrProblems(filename, contents) {
  const id = filename.slice(0, -3);
  const failures = [];
  const headingId = contents.match(/^#\s+([^\s]+)\s+[—-]\s+.+$/m)?.[1];
  const expectedHeadingId = historicalId.test(id) ? id.slice(0, 4) : id;
  const status = contents.match(/^- \*\*Status:\*\*\s+([^\n]+)$/m)?.[1]?.trim();

  if (!historicalId.test(id) && !parallelId.test(id)) {
    failures.push(`${filename}: id must be NNNN-slug (historical) or YYYYMMDD-slug (new)`);
  }
  if (headingId !== expectedHeadingId) {
    failures.push(`${filename}: heading id must be ${expectedHeadingId}`);
  }
  if (!status || ![...validStatuses].some((candidate) => status.startsWith(candidate))) {
    failures.push(`${filename}: status must begin with ${[...validStatuses].join(", ")}`);
  }
  if (!/^- \*\*Date:\*\*\s+\d{4}-\d{2}-\d{2}$/m.test(contents)) {
    failures.push(`${filename}: missing ISO Date metadata`);
  }
  for (const section of requiredSections) {
    if (!contents.includes(`## ${section}`))
      failures.push(`${filename}: missing section “${section}”`);
  }
  if (isCapped(id)) {
    const words = adrWords(contents);
    if (words > WORD_CAP) {
      failures.push(
        `${filename}: ${words} words; an ADR dated after ${CAP_FROM} holds at most ${WORD_CAP}. Keep the decision and its reasons; move the incident narrative, measurements and rejected drafts to the PR, an issue or docs/, linked from Context`,
      );
    }
  }
  return { id: expectedHeadingId, failures };
}

/**
 * Quotes that drifted. A fenced block whose first line is `// <path>:<line>` (or `<line>-<line>`)
 * claims to be the source from that line on; each of its remaining lines must equal the file's,
 * compared after trimming. `readSource(path)` returns the file's lines, or null when it is gone.
 * A bare `path:line` citation outside such a fence is not checked: it quotes nothing.
 */
export function quoteProblems(filename, contents, readSource) {
  const failures = [];
  const fence = /^```[^\n]*\n\/\/ (\S+?):(\d+)(?:-(\d+))?[ \t]*\n([\s\S]*?)\n```/gm;
  for (const match of contents.matchAll(fence)) {
    const [, file, start, end, body] = match;
    const quoted = body.split("\n");
    const count = end ? Number(end) - Number(start) + 1 : quoted.length;
    const lines = readSource(file);
    if (!lines) {
      failures.push(`${filename}: quotes ${file}:${start}, but that file does not exist`);
      continue;
    }
    for (let offset = 0; offset < Math.min(count, quoted.length); offset += 1) {
      const actual = lines[Number(start) - 1 + offset];
      if ((actual ?? "").trim() !== quoted[offset].trim()) {
        failures.push(
          `${filename}: quotes ${file}:${start}, but line ${Number(start) + offset} is ${JSON.stringify(
            (actual ?? "<past the end of the file>").trim(),
          )} where the record has ${JSON.stringify(quoted[offset].trim())}. Re-quote it or update the cited line`,
        );
        break;
      }
    }
  }
  return failures;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const directory = path.join(root, "docs/architecture/decisions");
  const entries = (await readdir(directory)).filter(
    (name) => name.endsWith(".md") && name !== "README.md" && name !== "0000-template.md",
  );
  const ids = new Map();
  const failures = [];

  for (const filename of entries) {
    const { id, failures: found } = adrProblems(
      filename,
      await readFile(path.join(directory, filename), "utf8"),
    );
    failures.push(...found);
    failures.push(
      ...quoteProblems(filename, await readFile(path.join(directory, filename), "utf8"), (file) => {
        const target = path.join(root, file);
        return existsSync(target) ? readFileSync(target, "utf8").split("\n") : null;
      }),
    );
    ids.set(id, [...(ids.get(id) ?? []), filename]);
  }
  for (const [id, filenames] of ids) {
    if (filenames.length > 1) failures.push(`duplicate ADR id ${id}: ${filenames.join(", ")}`);
  }

  const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  failures.push(...exactPinProblems(packageJson));
  for (const why of new Set(Object.values(EXACT_PINS))) {
    if (!existsSync(path.join(root, why)))
      failures.push(`scripts/check-adrs.mjs: EXACT_PINS cites ${why}, which does not exist`);
  }
  const dependencies = Object.keys(packageJson.dependencies ?? {});
  const adrTexts = await Promise.all(
    entries.map((filename) => readFile(path.join(directory, filename), "utf8")),
  );
  for (const name of undocumentedDependencies(dependencies, adrTexts)) {
    failures.push(
      `package.json: runtime dependency ${name} is named in no ADR. Write one (docs/architecture/decisions/), or, if it is half of an existing decision, name it there`,
    );
  }

  if (failures.length > 0) {
    console.error(`ADR validation failed:\n${failures.map((item) => `- ${item}`).join("\n")}`);
    process.exit(1);
  }

  console.log(`adrs: ${entries.length} records valid`);
}
