#!/usr/bin/env node
// A confirmed review finding's regression test failed before the fix: for each receipt that names
// a `*.review.test.*` as proof, the renamed test this branch added beside it is run at the reviewed
// commit (it must fail) and at HEAD (it must pass). A finding whose test cannot be found is
// reported as not checkable, never passed silently.
//
//   node scripts/review-proof.mjs [--pr <number>]

import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  isAncestor,
  isOnThisBranch,
  localReceipts,
  parseReceipt,
  parseReport,
  postedReceipts,
  RECEIPT_AGENTS,
  REVIEW_TEST,
  receiptProblems,
  reviewTestNamedBy,
} from "./review-receipt.mjs";
import { readBounded, runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

/** The `*.review.test.*` files a receipt's blocking findings name as proof. */
export function reviewTestsIn(receipt) {
  const blocking = RECEIPT_AGENTS[receipt.agent]?.blocking ?? [];
  return parseReport(receipt.report)
    .findings.filter((finding) => blocking.includes(finding.label))
    .flatMap((finding) => finding.proofs)
    .map(reviewTestNamedBy)
    .filter(Boolean);
}

/** The tests among `changed` that a review test became: same folder and stem, `.review` dropped. */
export function regressionTestsFor(reviewTest, changed) {
  const stem = reviewTest.replace(REVIEW_TEST, "$1");
  return changed.filter(
    (file) =>
      file.startsWith(`${stem}.`) && /\.test\.(tsx?|mjs)$/.test(file) && !REVIEW_TEST.test(file),
  );
}

/** One line per check: `{ ok, line }`. `run(sha, file)` returns the test run's exit status. */
export function proveReceipts(receipts, { changedSince, run, isOlder = () => false }) {
  const results = [];
  for (const receipt of receipts) {
    const laterPass = receipts.find(
      (other) =>
        other.agent === receipt.agent &&
        other.verdict === "PASS" &&
        other.head !== receipt.head &&
        isOlder(receipt.head, other.head),
    );
    for (const reviewTest of reviewTestsIn(receipt)) {
      const tests = regressionTestsFor(reviewTest, changedSince(receipt.head));
      if (tests.length === 0) {
        results.push({
          ok: false,
          line: `${receipt.agent}: ${reviewTest} has no renamed regression test beside it on this branch (not checkable); rename it to ${reviewTest.replace(".review.test.", ".test.")}`,
        });
        continue;
      }
      for (const test of tests) {
        const before = run(receipt.head, test);
        const after = run(null, test);
        const cleared = before === 0 && after === 0 && laterPass;
        const fault = cleared
          ? ""
          : before === 0
            ? " (it must fail before the fix)"
            : after !== 0
              ? " (it must pass at HEAD)"
              : "";
        const note = cleared
          ? ` (the fix was in the test; the same reviewer's PASS at ${laterPass.head.slice(0, 12)} clears it)`
          : fault;
        results.push({
          ok: fault === "",
          line: `${receipt.agent}: ${test} ${before === 0 ? "passes" : "fails"} at the reviewed ${receipt.head.slice(0, 12)} and ${after === 0 ? "passes" : "fails"} at HEAD${note}`,
        });
      }
    }
  }
  return results;
}

function git(args) {
  return String(readBounded("git", args, { encoding: "utf8", timeoutMs: SUBPROCESS_TIMEOUTS.git }));
}

function changedSince(sha) {
  return git(["diff", "--name-only", "--diff-filter=AM", `${sha}...HEAD`])
    .split("\n")
    .filter(Boolean);
}

function vitest(cwd, test) {
  return runBounded(path.join(process.cwd(), "node_modules/.bin/vitest"), ["run", test], {
    cwd,
    encoding: "utf8",
    timeoutMs: SUBPROCESS_TIMEOUTS.regressionTest,
  }).status;
}

function runAt(sha, test) {
  if (sha === null) return vitest(process.cwd(), test);
  const dir = mkdtempSync(path.join(tmpdir(), "review-proof-"));
  const tree = path.join(dir, "tree");
  try {
    git(["worktree", "add", "--detach", tree, sha]);
    symlinkSync(path.join(process.cwd(), "node_modules"), path.join(tree, "node_modules"));
    writeFileSync(path.join(tree, test), git(["show", `HEAD:${test}`]));
    return vitest(tree, test);
  } finally {
    runBounded("git", ["worktree", "remove", "--force", tree], {
      timeoutMs: SUBPROCESS_TIMEOUTS.git,
    });
    rmSync(dir, { recursive: true, force: true });
  }
}

function postedOn(pr) {
  try {
    return postedReceipts(pr);
  } catch (error) {
    console.warn(`review-proof: could not read receipts on #${pr} — ${error.message}`);
    return [];
  }
}

function main(args) {
  const pr = args[0] === "--pr" ? Number(args[1]) : Number.NaN;
  const found = [...localReceipts(), ...(Number.isInteger(pr) && pr > 0 ? postedOn(pr) : [])];
  const seen = new Set();
  const receipts = found
    .map((entry) => parseReceipt(entry.text))
    .filter((receipt) => receipt && receiptProblems(receipt).length === 0)
    .filter((receipt) => isOnThisBranch(receipt.head))
    .filter((receipt) => {
      const key = `${receipt.agent} ${receipt.head}`;
      return seen.has(key) ? false : seen.add(key);
    });
  const results = proveReceipts(receipts, { changedSince, run: runAt, isOlder: isAncestor });
  for (const result of results) console.log(`${result.ok ? "ok" : "FAIL"} ${result.line}`);
  console.log(
    `review-proof: ${results.filter((r) => r.ok).length} of ${results.length} finding tests proved`,
  );
  return results.every((result) => result.ok) ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
