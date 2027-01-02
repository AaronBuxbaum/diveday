#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { runBounded, SUBPROCESS_TIMEOUTS } from "../subprocess.mjs";
import { GH_MAX_BUFFER, repoSlug } from "../tracker.mjs";

const WEEKLY_FILES = path.join(import.meta.dirname, "weekly-files.json");
const DRILL_JOB = /^Drill (.+)$/;
const JUDGED = new Set(["success", "failure", "timed_out", "startup_failure"]);

/** @param {{ id: number, conclusion: string | null }[]} newestFirst */
export function newestJudgedRun(newestFirst) {
  return newestFirst.find((run) => run.conclusion !== null && JUDGED.has(run.conclusion)) ?? null;
}

/**
 * @param {{ name: string, conclusion: string | null }[]} jobs
 * @param {string[]} weekly
 * @returns {string[]}
 */
export function redFiles(jobs, weekly) {
  const red = jobs.flatMap(({ name, conclusion }) => {
    const file = DRILL_JOB.exec(name)?.[1];
    return file && conclusion !== "success" && conclusion !== "skipped" ? [file] : [];
  });
  const diedBeforeDrilling = red.length === 0;
  if (diedBeforeDrilling) return weekly;
  return weekly.filter((file) => red.includes(file));
}

/** @param {string} resource */
function read(resource) {
  const result = runBounded("gh", ["api", resource], {
    encoding: "utf8",
    maxBuffer: GH_MAX_BUFFER,
    timeoutMs: SUBPROCESS_TIMEOUTS.ghCli,
  });
  if (result.status !== 0) throw new Error(`gh api ${resource} failed: ${result.stderr}`);
  return JSON.parse(String(result.stdout));
}

/** @param {{ get?: (resource: string) => any, weekly: string[], repo?: string }} options */
export function redOnMain({ get = read, weekly, repo = repoSlug() }) {
  const { workflow_runs: runs } = get(
    `repos/${repo}/actions/workflows/mutation.yml/runs?branch=main&status=completed&per_page=30`,
  );
  const run = newestJudgedRun(runs);
  if (!run || run.conclusion === "success") return [];
  return redFiles(get(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`).jobs, weekly);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const weekly = JSON.parse(readFileSync(WEEKLY_FILES, "utf8"));
  console.log(JSON.stringify(redOnMain({ weekly })));
}
