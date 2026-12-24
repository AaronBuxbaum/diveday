#!/usr/bin/env node
/**
 * A safety file's branches are tested (ADR 20261015-coverage-and-mutation-testing).
 *
 * `node scripts/coverage-floors.mjs [coverage/coverage-final.json] [--base <ref>] [--was <main's report>]`
 *
 * @guard-off needs a whole coverage run, so CI's coverage-floors job runs it
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { SAFETY_FILES } from "./coverage-safety-files.mjs";
import { changedLines, gitChangedFiles, gitDiff } from "./mutation/diff.mjs";

export const BRANCH_FLOOR = 80;
export const DEFAULT_REPORT = "coverage/coverage-final.json";
const NO_LINES = new Set();

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isLine = (value) => Number.isSafeInteger(value) && value > 0;
// V8 can count an `if` fewer times than its body after an `await`, so the reporter's subtraction
// for the missing `else` goes below zero. That proves nothing ran, and reads as untested.
const isCount = (value) => Number.isSafeInteger(value);

function repositoryPath(key) {
  const at = key.replaceAll("\\", "/").lastIndexOf("/src/");
  return at === -1 ? key : key.slice(at + 1);
}

function branchesOf(file, entry) {
  if (!isRecord(entry) || !isRecord(entry.branchMap) || !isRecord(entry.b))
    throw new Error(`${file}: no branch data`);
  return Object.entries(entry.branchMap).flatMap(([id, branch]) => {
    const counts = entry.b[id];
    const opens = branch?.loc?.start?.line;
    if (!isLine(opens) || !Array.isArray(counts) || counts.length !== branch.locations?.length)
      throw new Error(`${file}: branch ${id} is malformed`);
    return counts.map((count, side) => {
      if (!isCount(count)) throw new Error(`${file}: branch ${id} has a bad count`);
      return { opens, line: branch.locations[side]?.start?.line ?? opens, ran: count > 0 };
    });
  });
}

export function branchesByFile(report) {
  if (!isRecord(report)) throw new Error("the coverage report must be an object");
  return new Map(
    Object.entries(report).map(([key, entry]) => {
      const file = repositoryPath(key);
      return [file, branchesOf(file, entry)];
    }),
  );
}

const atLines = (branches) => [...new Set(branches.map(({ line }) => line))].join(", ");

export function judgeFile({ file, branches, changed = NO_LINES, was }) {
  const untested = branches.filter((branch) => !branch.ran);
  const touched = untested.filter(({ opens, line }) => changed.has(line) || changed.has(opens));
  const before = was?.filter((branch) => !branch.ran).length ?? untested.length;
  const held = branches.length - untested.length;
  const percent = branches.length === 0 ? 100 : (100 * held) / branches.length;
  const problems = [];
  if (touched.length > 0)
    problems.push(
      `${file}: this change leaves a branch no test takes at line ${atLines(touched)}. Add a test that takes it. If nothing can reach it, delete it, or give the value a type that makes it impossible.`,
    );
  else if (untested.length > before)
    problems.push(
      `${file}: ${untested.length} branches no test takes, ${untested.length - before} more than on main, so a test stopped taking one. Untested: line ${atLines(untested)}.`,
    );
  if (percent < BRANCH_FLOOR)
    problems.push(
      `${file}: tests take ${held} of its ${branches.length} branches (${percent.toFixed(1)}%), under the ${BRANCH_FLOOR}% every safety file keeps. Untested: line ${atLines(untested)}.`,
    );
  return problems;
}

export function judgeCoverage({ report, files, changed = new Map(), mainReport = {} }) {
  const measured = branchesByFile(report);
  const onMain = branchesByFile(mainReport);
  return files.flatMap((file) => {
    const branches = measured.get(file);
    if (branches === undefined)
      return [
        `${file}: no coverage recorded. If it moved, update scripts/coverage-safety-files.mjs.`,
      ];
    return judgeFile({ file, branches, changed: changed.get(file), was: onMain.get(file) });
  });
}

function changedSince(root, base) {
  const paths = gitChangedFiles(root, base).flatMap(({ path: file, from }) =>
    from ? [from, file] : [file],
  );
  const sources = paths.filter((file) => file.startsWith("src/"));
  return sources.length === 0 ? new Map() : changedLines(gitDiff(root, base, sources));
}

function main(args) {
  const root = path.join(import.meta.dirname, "..");
  let problems;
  let base;
  let reportPath = DEFAULT_REPORT;
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { base: { type: "string" }, was: { type: "string" } },
    });
    base = values.base;
    reportPath = positionals[0] ?? DEFAULT_REPORT;
    const mainReport = values.was && path.resolve(root, values.was);
    problems = judgeCoverage({
      report: JSON.parse(readFileSync(path.resolve(root, reportPath), "utf8")),
      files: SAFETY_FILES,
      changed: base ? changedSince(root, base) : undefined,
      mainReport:
        mainReport && existsSync(mainReport)
          ? JSON.parse(readFileSync(mainReport, "utf8"))
          : undefined,
    });
  } catch (error) {
    console.error(
      `coverage-floors: cannot judge ${reportPath} (${error.message}). \`pnpm coverage:floors\` writes it.`,
    );
    return 1;
  }
  for (const problem of problems) console.error(`- ${problem}`);
  if (problems.length > 0) return 1;
  console.log(
    `coverage-floors: ${SAFETY_FILES.length} safety files keep ${BRANCH_FLOOR}% of their branches tested${base ? ", and this change left none it touched untested" : ""}.`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = main(process.argv.slice(2));
