#!/usr/bin/env node
/**
 * Puts the newest coverage report `main` recorded at or before a base commit beside this run's own.
 *
 * `node scripts/fetch-base-coverage.mjs <base ref> <directory>` (needs `GH_TOKEN`)
 */
import process from "node:process";
import { pathToFileURL } from "node:url";
import { readBounded } from "./subprocess.mjs";

const ARTIFACT = "coverage-report";
const COMMITS_BACK = 1000;
const PAGE_SIZE = 100;

export function everyPage(readPage) {
  const all = [];
  for (let page = 1; ; page += 1) {
    const found = readPage(page);
    all.push(...found);
    if (found.length < PAGE_SIZE) return all;
  }
}

/** The run holding the report nearest the front of `commits`, or null. */
export function newestReport(artifacts, commits) {
  const usable = artifacts.filter(
    ({ expired, workflow_run: run }) => !expired && run?.head_branch === "main",
  );
  for (const commit of commits) {
    const found = usable.find(({ workflow_run: run }) => run.head_sha === commit);
    if (found) return found.workflow_run.id;
  }
  return null;
}

function main([base, directory]) {
  const run = (command, args) =>
    readBounded(command, args, { encoding: "utf8", timeoutMs: 120_000 }).trim();
  const repository = process.env.GITHUB_REPOSITORY;
  const commits = run("git", ["rev-list", "--first-parent", `-n${COMMITS_BACK}`, base]).split("\n");
  const reports = everyPage((page) => {
    const query = `name=${ARTIFACT}&per_page=${PAGE_SIZE}&page=${page}`;
    return JSON.parse(run("gh", ["api", `repos/${repository}/actions/artifacts?${query}`]))
      .artifacts;
  });
  const found = newestReport(reports, commits);
  if (found === null) {
    console.log("base-coverage: main has recorded no report at or before this base");
    return;
  }
  run("gh", ["run", "download", `${found}`, "-R", repository, "-n", ARTIFACT, "-D", directory]);
  console.log(`base-coverage: comparing with main's run ${found}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2));
