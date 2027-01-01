#!/usr/bin/env node
// Sets the `Reviews` status on a pull request's head: yellow while a review is owed, red when one
// found something or the description is wrong, green when nothing is owed (.github/workflows/reviews.yml).
//
//   node scripts/reviews-status.mjs --pr <number> [--post | --needs-proof | --prove]

import { appendFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { bodyProblems, changedFiles, claimedIssues, closesProblems } from "./check-pr-body.mjs";
import { REFEREE_AGENT, refereeProblems, reportFor } from "./check-referee-edits.mjs";
import { FORCE_LABEL, gate, resolveDiffScope } from "./ci-stack-gate.mjs";
import { proveOnThisBranch, reviewTestsIn } from "./review-proof.mjs";
import {
  isAncestor,
  isOnThisBranch,
  parseReceipt,
  postedReceipts,
  RECEIPT_AGENTS,
  receiptProblems,
  receiptsFor,
  renderReceipt,
} from "./review-receipt.mjs";
import { readBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";
import { isForkPull, tracker } from "./tracker.mjs";

const STATUS_LENGTH = 140;
const AGENTS = Object.keys(RECEIPT_AGENTS);

const passed = (agent, head) => ({
  source: "assumed",
  text: renderReceipt({ agent, head, report: "Verdict: PASS\n## Findings\n## Dropped\nnone" }),
});

const agentOf = (entry) => parseReceipt(entry.text)?.agent;

export function verdict({
  body,
  files,
  loosens = 0,
  receipts,
  head,
  onBranch,
  isOlder,
  unclosed = [],
  proofs = [],
}) {
  const known = (sha) => sha === head || onBranch(sha);
  const accepted = (agent, found) => receiptsFor(agent, found, known, isOlder).accepted.length > 0;
  const problems = (found) => [
    ...bodyProblems({ body, files, receipts: found, onBranch: known, isOlder }),
    ...refereeProblems({ loosens }, body, { reviewed: accepted(REFEREE_AGENT, found) }),
  ];
  const assumed = AGENTS.map((agent) => passed(agent, head));
  const wrong = [
    ...problems(assumed),
    ...unclosed,
    ...proofs.filter((proof) => !proof.ok).map((proof) => proof.line),
  ];
  const missing = AGENTS.map((agent) => {
    const real = receipts.filter((entry) => agentOf(entry) === agent);
    const others = assumed.filter((entry) => agentOf(entry) !== agent);
    const stated = problems([...others, ...real]).filter((line) => !wrong.includes(line));
    return { agent, real, stated };
  });
  const refused = missing.filter(
    ({ agent, real }) =>
      !accepted(agent, real) &&
      real.some((entry) => {
        const receipt = parseReceipt(entry.text);
        return (
          receipt !== null &&
          receipt.verdict === "ISSUES" &&
          receiptProblems(receipt).length === 0 &&
          known(receipt.head)
        );
      }),
  );
  const owed = missing.filter((entry) => entry.stated.length > 0 && !refused.includes(entry));
  const lines = [
    ...wrong,
    ...refused.map(
      ({ agent }) => `\`${agent}\` found something, and no later PASS from it clears it.`,
    ),
    ...owed.flatMap((entry) => entry.stated),
  ];
  const names = (entries) => entries.map((entry) => entry.agent).join(", ");
  if (refused.length > 0) return say("failure", `Found something to fix: ${names(refused)}`, lines);
  if (wrong.length > 0) return say("failure", `To fix: ${wrong[0]}`, lines);
  if (owed.length > 0) return say("pending", `Waiting for ${names(owed)}`, lines);
  return say("success", "No review is owed", lines);
}

function say(state, description, lines) {
  const short =
    description.length > STATUS_LENGTH
      ? `${description.slice(0, STATUS_LENGTH - 1)}…`
      : description;
  return { state, description: short, lines };
}

const summaryOf = (pr, { description, lines }) =>
  `${[`# Reviews of #${pr}`, description, ...lines.map((line) => `- ${line}`)].join("\n\n")}\n`;

export const coveredByTop = (layer) =>
  layer.state === "open" && !layer.labels.some((label) => label.name === FORCE_LABEL);

export const provenBy = (results) =>
  results
    ? JSON.parse(results)
    : [{ ok: false, line: "A finding names a test that was never run to prove its fix." }];

const headSha = () =>
  String(
    readBounded("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      timeoutMs: SUBPROCESS_TIMEOUTS.git,
    }),
  ).trim();

function writeTo(variable, text) {
  if (process.env[variable]) appendFileSync(process.env[variable], text);
}

async function stackOf(pull, read) {
  const env = {
    GITHUB_EVENT_NAME: "pull_request",
    PR_NUMBER: String(pull.number),
    PR_BASE_REF: pull.base.ref,
    DEFAULT_BRANCH: pull.base.repo.default_branch,
  };
  const result = await gate(
    env,
    async () => read.listStacks(),
    undefined,
    async () => pull.labels.map((label) => label.name),
  );
  return resolveDiffScope(result, env, async (number) => read.getPull(number));
}

async function main(args) {
  const number = Number(args[args.indexOf("--pr") + 1]);
  if (!args.includes("--pr") || !Number.isInteger(number) || number <= 0) {
    console.error(
      "Usage: node scripts/reviews-status.mjs --pr <number> [--post | --needs-proof | --prove]",
    );
    return 2;
  }
  const read = tracker();
  const pull = read.getPull(number);
  const receipts = postedReceipts(number).filter(
    ({ text }) => receiptProblems(parseReceipt(text)).length === 0,
  );
  const named = receipts
    .map(({ text }) => parseReceipt(text))
    .filter((receipt) => isOnThisBranch(receipt.head));
  const provable = named.some((receipt) => reviewTestsIn(receipt).length > 0);
  if (args.includes("--needs-proof")) {
    writeTo("GITHUB_OUTPUT", `needed=${provable && !isForkPull(pull)}\n`);
    return 0;
  }
  if (args.includes("--prove")) {
    writeTo("GITHUB_OUTPUT", `results=${JSON.stringify(proveOnThisBranch(named))}\n`);
    return 0;
  }

  const head = headSha();
  const post = (sha, { state, description }) => {
    if (!args.includes("--post")) return;
    const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run } = process.env;
    const target_url = run ? `${server}/${repo}/actions/runs/${run}` : undefined;
    read.setStatus(sha, { context: "Reviews", state, description, target_url });
  };

  const stack = await stackOf(pull, read);
  if (stack.run === false) {
    post(head, { state: "success", description: `Covered by #${stack.top}` });
    console.log(`reviews: covered by #${stack.top}`);
    return 0;
  }

  const base = stack.diffBase || `origin/${pull.base.ref}`;
  const body = pull.body ?? "";
  const branch = pull.head.ref;
  const result = verdict({
    body,
    files: changedFiles({ base }),
    loosens: reportFor({ base, head, body }).report.loosens,
    receipts,
    head,
    onBranch: (sha) => isOnThisBranch(sha),
    isOlder: (older, newer) => isAncestor(older, newer),
    unclosed: closesProblems({ body, claimed: claimedIssues(branch) ?? [], head: branch }),
    proofs: provable ? provenBy(process.env.PROOFS) : [],
  });
  post(head, result);
  const below = (stack.layers ?? []).slice(0, (stack.layers ?? []).indexOf(number));
  for (const layer of below.map((entry) => read.getPull(entry)).filter(coveredByTop)) {
    post(layer.head.sha, { state: "success", description: `Covered by #${number}` });
  }
  const summary = summaryOf(number, result);
  console.log(summary);
  writeTo("GITHUB_STEP_SUMMARY", summary);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
