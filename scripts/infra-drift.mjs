#!/usr/bin/env node
/**
 * Infra merged to main is not infra deployed: deploying is a reviewed `workflow_dispatch` or
 * `pnpm infra:deploy`, so an alarm, a schedule or a bucket rule can merge, be called done, and
 * never exist in AWS. `.github/workflows/infra.yml` runs `cdk diff` against main weekly; this
 * reads that text and keeps one issue, {@link ISSUE_TITLE}, in step with it: opened (or
 * commented with the week's stacks) while any stack differs, closed once none does.
 *
 *   node scripts/infra-drift.mjs cdk-diff.txt                 # print the stacks that differ
 *   node scripts/infra-drift.mjs cdk-diff.txt --file-issue    # and reconcile the issue
 *
 * The job that runs it holds no AWS credentials: the diff job hands it the text as an artifact.
 */

import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { findIssueProblems, LABEL as TRIAGE_LABEL } from "./check-follow-ups.mjs";
import { renderFollowUpBody } from "./file-follow-up.mjs";
import { tracker as githubTracker } from "./tracker.mjs";

export const ISSUE_TITLE = "Infra on main is not deployed";

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/**
 * The stacks whose `cdk diff` section shows a change. Throws on text that names no stack, so a
 * diff that never ran reads as a failure rather than as "deployed".
 */
export function driftedStacks(diffText) {
  const lines = diffText.replace(ANSI, "").split("\n");
  const stacks = [];
  /** @type {{ name: string, same: boolean } | null} */
  let current = null;
  for (const line of lines) {
    const header = line.match(/^Stack (\S+)/);
    if (header) {
      current = { name: header[1], same: false };
      stacks.push(current);
    } else if (current && /There were no differences/.test(line)) {
      current.same = true;
    }
  }
  if (stacks.length === 0) {
    throw new Error("infra-drift: the cdk diff output names no stack; read the diff job's log");
  }
  return stacks.filter((stack) => !stack.same).map((stack) => stack.name);
}

export function issueBody(stacks, runUrl) {
  return renderFollowUpBody({
    kind: "risk",
    effort: "S",
    touches: [".github/workflows/infra.yml", "infra/lib/infra-stack.ts", "infra/lib/stack/"],
    noticed: `A cdk diff against main shows changes no deploy has applied, in ${stacks.join(", ")}. Whatever merged there (an alarm, a schedule, a bucket rule) does not exist in AWS yet.${runUrl ? ` Run: ${runUrl}` : ""}`,
    why: "A green main deploys itself (.github/workflows/aws-deploy.yml) unless the change removes or replaces something, or changes a credential Vercel must be sent. Those need a human: a required reviewer approves the infra-deploy environment, or an operator runs pnpm infra:deploy with AWS credentials. Nothing an agent holds can do it.",
    proposed:
      "Read the diff in the linked run. If every change is intended, deploy with the Infra workflow's deploy command (Actions, Run workflow, command deploy) and approve it. If one is not, revert it on main first.",
    prompt:
      "A workflow run (`.github/workflows/infra.yml` weekly, or `.github/workflows/aws-deploy.yml` after a merge) found stacks whose `cdk diff` against main is not empty, so merged infrastructure is not deployed. Read the linked run's diff and `docs/engineering/infrastructure-runbook.md`, check each change against the pull request that introduced it in `infra/lib/infra-stack.ts`, and ask Aaron to approve the deploy run. Close this issue when the next diff is empty (the workflow closes it itself).",
  });
}

/** Opens, comments on, or closes the issue. Returns `opened`, `commented`, `closed` or `nothing`. */
export function reconcileIssue({ stacks, runUrl, tracker, log = console.log }) {
  const open = tracker
    .listIssues({ label: TRIAGE_LABEL })
    .find((issue) => issue.title === ISSUE_TITLE);
  if (stacks.length === 0) {
    if (!open) return "nothing";
    tracker.comment(
      open.number,
      `The cdk diff is empty: main is deployed.${runUrl ? ` Run: ${runUrl}` : ""}`,
    );
    tracker.closeIssue(open.number);
    log(`infra-drift: closed #${open.number}.`);
    return "closed";
  }
  if (open) {
    tracker.comment(
      open.number,
      `Still not deployed: ${stacks.join(", ")}.${runUrl ? ` Run: ${runUrl}` : ""}`,
    );
    log(`infra-drift: commented on #${open.number}.`);
    return "commented";
  }
  const body = issueBody(stacks, runUrl);
  const { problems } = findIssueProblems({ number: 0, title: ISSUE_TITLE, body });
  if (problems.length > 0) {
    throw new Error(`infra-drift: the issue body fails check:follow-ups:\n${problems.join("\n")}`);
  }
  const created = tracker.createIssue({ title: ISSUE_TITLE, body, labels: [TRIAGE_LABEL] });
  log(`infra-drift: opened #${created?.number}.`);
  return "opened";
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, ...flags] = process.argv.slice(2);
  const differing = driftedStacks(readFileSync(file, "utf8"));
  if (flags.includes("--changed")) {
    console.log(differing.length > 0);
    process.exit(0);
  }
  const stacks = flags.includes("--deployed") ? [] : differing;
  const summary = stacks.length
    ? `Infra on main is not deployed: ${stacks.join(", ")} differ from AWS.`
    : "Infra on main matches what is deployed.";
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  if (flags.includes("--file-issue")) {
    const at = flags.indexOf("--run-url");
    reconcileIssue({ stacks, runUrl: at === -1 ? "" : flags[at + 1], tracker: githubTracker() });
  }
}
