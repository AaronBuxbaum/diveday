#!/usr/bin/env node
/**
 * A safety file's branches are tested (ADR 20261015-coverage-and-mutation-testing).
 *
 * `node scripts/coverage-floors.mjs [coverage/coverage-final.json]`
 *
 * @guard-off needs a whole coverage run, so CI's coverage-floors job runs it
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { SAFETY_FILES } from "./coverage-safety-files.mjs";

export const DEFAULT_REPORT = "coverage/coverage-final.json";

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
      return { line: branch.locations[side]?.start?.line ?? opens, ran: count > 0 };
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

export function judgeCoverage({ report, files }) {
  const measured = branchesByFile(report);
  return files.flatMap((file) => {
    const branches = measured.get(file);
    if (branches === undefined)
      return [
        `${file}: no coverage recorded. If it moved, update scripts/coverage-safety-files.mjs.`,
      ];
    const untested = branches.filter((branch) => !branch.ran).map(({ line }) => line);
    if (untested.length === 0) return [];
    return [
      `${file}: no test takes the branch at line ${[...new Set(untested)].join(", ")}. Add a test that takes it. If nothing can reach it, delete it, or give the value a type that makes it impossible.`,
    ];
  });
}

/** @param {string[]} args */
function main([reportPath = DEFAULT_REPORT]) {
  const root = path.join(import.meta.dirname, "..");
  let problems;
  try {
    problems = judgeCoverage({
      report: JSON.parse(readFileSync(path.resolve(root, reportPath), "utf8")),
      files: SAFETY_FILES,
    });
  } catch (error) {
    console.error(
      `coverage-floors: cannot judge ${reportPath} (${error.message}). \`pnpm coverage:floors\` writes it.`,
    );
    return 1;
  }
  for (const problem of problems) console.error(`- ${problem}`);
  if (problems.length > 0) return 1;
  console.log(`coverage-floors: a test takes every branch of ${SAFETY_FILES.length} safety files.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = main(process.argv.slice(2));
