#!/usr/bin/env node
// A review by a receipt agent is a file, not a claim: `.agent-out/reviews/<head>/<agent>.md`, its
// header naming the agent, the reviewed commit and the verdict, its body the report in the shape
// docs/agents/review-rubric.md sets. The SubagentStop hook (`save-review-receipt.mjs`) or `save` writes it;
// `check-pr-body.mjs` accepts a "launched" line only with one; `post` publishes it in
// the pull request's Artifacts tab and has the `Reviews` status judged again.
//
//   node scripts/review-receipt.mjs check <file>...
//   node scripts/review-receipt.mjs save --agent <name> --head <sha> --report <file>
//   node scripts/review-receipt.mjs post --pr <number>

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";
import { tracker } from "./tracker.mjs";

export const RECEIPT_MARKER = "<!-- review-receipt -->";
export const RECEIPTS_DIR = ".agent-out/reviews";
export const VERDICTS = ["PASS", "ISSUES", "BLOCKED"];

/** The finding labels each receipt agent may use; the first ones are those PASS cannot carry. */
export const RECEIPT_AGENTS = {
  "dive-domain-expert": { labels: ["confirmed", "possible"], blocking: ["confirmed"] },
  "security-reviewer": { labels: ["confirmed", "possible"], blocking: ["confirmed"] },
  "referee-reviewer": { labels: ["loosened", "neutral", "tightened"], blocking: ["loosened"] },
};

const SESSION_APP = "claude[bot]";
const SHA = /^[0-9a-f]{40}$/;
export const REVIEW_TEST = /(\S+)\.review\.test\.(tsx?|mjs)\b/;

export function reviewTestNamedBy(proof) {
  const named = proof.match(REVIEW_TEST)?.[0];
  return named && !named.includes("*") ? named.replace(/^["']?(\.\/)?/, "") : undefined;
}

function sections(report) {
  /** @type {Record<string, string[]>} */
  const found = {};
  /** @type {string[] | null} */
  let current = null;
  for (const line of report.split("\n")) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      current = [];
      found[heading[1].toLowerCase()] = current;
    } else if (current) {
      current.push(line);
    }
  }
  return found;
}

/** The report's parts: verdict, findings `{ label, text, proofs }`, dropped lines, blocked reason. */
export function parseReport(report) {
  const text = String(report ?? "").replace(/\r\n/g, "\n");
  const verdict = text.match(/^\s*Verdict:\s*(\S+)/i)?.[1]?.toUpperCase() ?? null;
  const parts = sections(text);
  const findings = (parts.findings ?? [])
    .map((line) => line.match(/^\s*[-*]\s+\**([a-z]+)\**:\s*(.*)$/i))
    .filter((match) => match !== null)
    .map(([, label, rest]) => ({
      label: label.toLowerCase(),
      text: rest,
      proofs: [...rest.matchAll(/`([^`]+)`/g)].map((match) => match[1].trim()),
    }));
  const dropped = (parts.dropped ?? []).map((line) => line.trim()).filter(Boolean);
  const blocked = text.match(/^\s*Blocked:\s*(\S.*)$/im)?.[1] ?? null;
  return { verdict, findings, dropped, blocked };
}

/** Every way `report` misses the rubric for `agent`, as sentences. Empty means it follows it. */
export function reportProblems(agent, report) {
  const rules = RECEIPT_AGENTS[agent];
  if (!rules)
    return [`${agent} is not a receipt agent (${Object.keys(RECEIPT_AGENTS).join(", ")})`];
  const { verdict, findings, dropped, blocked } = parseReport(report);
  const problems = [];
  if (verdict === null || !VERDICTS.includes(verdict)) {
    problems.push(`the first line is "Verdict: ${VERDICTS.join(" | ")}"`);
  }
  for (const finding of findings) {
    if (!rules.labels.includes(finding.label)) {
      problems.push(`a finding is labelled ${rules.labels.join(", ")}, not "${finding.label}"`);
    }
    if (finding.proofs.length === 0) {
      problems.push(
        `the ${finding.label} finding "${finding.text.slice(0, 60)}" names its proof in backticks: the command you ran, or the path:line you traced`,
      );
    }
  }
  const blocking = findings.filter((finding) => rules.blocking.includes(finding.label));
  if (verdict === "PASS" && blocking.length > 0) {
    problems.push(`PASS carries no ${rules.blocking.join(" or ")} finding; the verdict is ISSUES`);
  }
  if (verdict === "ISSUES" && findings.length === 0) {
    problems.push("ISSUES lists at least one finding under ## Findings");
  }
  if (verdict === "BLOCKED" && !blocked) {
    problems.push('BLOCKED says why on a "Blocked: <reason>" line');
  }
  if (dropped.length === 0) {
    problems.push(
      'the report ends with ## Dropped: one line per finding you could not prove, or "none"',
    );
  }
  return problems;
}

/** The receipt file's text for a report. */
export function renderReceipt({ agent, head, report }) {
  const { verdict } = parseReport(report);
  return `${RECEIPT_MARKER}\nagent: ${agent}\nhead: ${head}\nverdict: ${verdict}\n\n${String(report).trim()}\n`;
}

/** A receipt's header and report, or null when `text` is not a receipt. */
export function parseReceipt(text) {
  const body = String(text ?? "").replace(/\r\n/g, "\n");
  if (!body.startsWith(RECEIPT_MARKER)) return null;
  const header = body.match(/^agent: (\S+)\nhead: (\S+)\nverdict: (\S+)\n/m);
  if (!header) return null;
  const [, agent, head, verdict] = header;
  const report = body.slice(body.indexOf(header[0]) + header[0].length).trim();
  return { agent, head, verdict, report };
}

/** Every way a receipt fails, as sentences. */
export function receiptProblems(receipt) {
  if (!receipt)
    return ["not a receipt: it starts with the receipt marker and the three header lines"];
  const problems = [];
  if (!SHA.test(receipt.head)) problems.push(`head "${receipt.head}" is a full commit sha`);
  const report = reportProblems(receipt.agent, receipt.report);
  problems.push(...report);
  if (report.length === 0 && parseReport(receipt.report).verdict !== receipt.verdict) {
    problems.push("the header's verdict is the report's verdict");
  }
  return problems;
}

export function worktreeReceiptDirs(
  cwd = process.cwd(),
  listWorktrees = () =>
    runBounded("git", ["worktree", "list", "--porcelain"], {
      cwd,
      encoding: "utf8",
      timeoutMs: SUBPROCESS_TIMEOUTS.git,
    }).stdout,
) {
  const worktrees = String(listWorktrees() ?? "")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
  return [...new Set([path.resolve(cwd), ...worktrees])].map((root) =>
    path.join(root, RECEIPTS_DIR),
  );
}

function receiptsUnder(dir) {
  if (!existsSync(dir)) return [];
  const found = [];
  for (const head of readdirSync(dir)) {
    const folder = path.join(dir, head);
    if (!statSync(folder).isDirectory()) continue;
    for (const file of readdirSync(folder).filter((name) => name.endsWith(".md"))) {
      found.push({
        source: path.join(folder, file),
        text: readFileSync(path.join(folder, file), "utf8"),
      });
    }
  }
  return found;
}

/** The receipts saved under each of `dirs` (every worktree of this clone), each `{ source, text }`. */
export function localReceipts(dirs = worktreeReceiptDirs()) {
  return [dirs].flat().flatMap(receiptsUnder);
}

/** The receipts published as artifacts on pull request `pr`, every version, by its owner or a session of theirs. */
export function postedReceipts(pr, read = tracker()) {
  const publishers = [read.repo.split("/")[0], SESSION_APP];
  return read
    .listArtifactVersions(pr)
    .filter(({ author, body }) => publishers.includes(author) && body.startsWith(RECEIPT_MARKER))
    .map(({ name, body }) => ({ source: `${name} on #${pr}`, text: body }));
}

/** Whether commit `older` is `newer` or one of its ancestors. */
export function isAncestor(older, newer, cwd = process.cwd()) {
  if (!SHA.test(older)) return false;
  const result = runBounded("git", ["merge-base", "--is-ancestor", older, newer], {
    cwd,
    encoding: "utf8",
    timeoutMs: SUBPROCESS_TIMEOUTS.git,
  });
  return result.status === 0;
}

/** Whether commit `sha` is in HEAD's history and not already on origin/main. */
export function isOnThisBranch(sha, cwd = process.cwd()) {
  return isAncestor(sha, "HEAD", cwd) && !isAncestor(sha, "origin/main", cwd);
}

/** The blocking findings of a receipt that name no `*.review.test.*` for review-proof to run. */
function unprovenBlocking(receipt) {
  const blocking = RECEIPT_AGENTS[receipt.agent].blocking;
  return parseReport(receipt.report).findings.filter(
    (finding) => blocking.includes(finding.label) && !finding.proofs.some(reviewTestNamedBy),
  );
}

/**
 * The receipts among `found` that let `agent` count as launched, and why the others were set
 * aside. A PASS counts; an ISSUES counts when every blocking finding names a review test that
 * review-proof.mjs holds to failing before the fix, or once a PASS for a later commit follows it;
 * a BLOCKED never counts. `onBranch(sha)` says whether the reviewed commit belongs to this
 * branch, `isOlder(a, b)` whether commit `a` is an ancestor of `b`.
 * @param {string} agent
 * @param {{ source: string, text: string }[]} found
 * @param {(sha: string) => boolean} onBranch
 * @param {(sha: string, other: string) => boolean} [isOlder]
 */
export function receiptsFor(agent, found, onBranch, isOlder = () => false) {
  const valid = [];
  const setAside = [];
  for (const { source, text } of found) {
    const receipt = parseReceipt(text);
    if (!receipt || receipt.agent !== agent) continue;
    const problems = receiptProblems(receipt);
    if (problems.length > 0) setAside.push(`${source}: ${problems.join("; ")}`);
    else if (!onBranch(receipt.head)) {
      setAside.push(
        `${source}: reviewed ${receipt.head.slice(0, 12)}, which is not in this branch's history or is already on origin/main`,
      );
    } else if (receipt.verdict === "BLOCKED") {
      setAside.push(`${source}: BLOCKED, so the review did not happen`);
    } else valid.push({ source, receipt });
  }
  const open = valid.filter(
    ({ receipt }) => receipt.verdict === "ISSUES" && unprovenBlocking(receipt).length > 0,
  );
  const clears = (pass) =>
    open.every(({ receipt }) => pass.head !== receipt.head && !isOlder(pass.head, receipt.head));
  const passes = valid.filter(({ receipt }) => receipt.verdict === "PASS" && clears(receipt));
  const proven = valid.filter(
    ({ receipt }) => receipt.verdict === "ISSUES" && unprovenBlocking(receipt).length === 0,
  );
  for (const { source, receipt } of open) {
    const labels = [...new Set(unprovenBlocking(receipt).map((finding) => finding.label))];
    setAside.push(
      `${source}: ISSUES with a ${labels.join(" and ")} finding no review test proves; a later PASS receipt from ${agent} clears it`,
    );
  }
  const accepted =
    passes.length > 0 || (open.length === 0 && proven.length > 0)
      ? [...passes, ...proven].map(({ receipt }) => receipt)
      : [];
  return { accepted, setAside };
}

/** Writes a receipt for a report saved by hand, when it follows the rubric: `{ file, problems }`. */
export function saveReceipt({ agent, head, report }, { dir = RECEIPTS_DIR, onBranch }) {
  const receipt = parseReceipt(renderReceipt({ agent, head, report }));
  const problems = receiptProblems(receipt);
  if (problems.length === 0 && !onBranch(head)) {
    problems.push(
      `${head.slice(0, 12)} is not a commit of this branch, or is already on origin/main`,
    );
  }
  if (problems.length > 0) return { file: null, problems };
  const file = path.join(dir, head, `${agent}.md`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, renderReceipt({ agent, head, report }));
  return { file, problems };
}

function argValue(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

function main(args) {
  const [command, ...rest] = args;
  if (command === "check" && rest.length > 0) {
    let failed = false;
    for (const file of rest) {
      const problems = receiptProblems(parseReceipt(readFileSync(file, "utf8")));
      if (problems.length > 0) failed = true;
      console.log(problems.length > 0 ? `${file}:\n- ${problems.join("\n- ")}` : `${file}: ok`);
    }
    return failed ? 1 : 0;
  }
  if (command === "save") {
    const reportFile = argValue(rest, "--report");
    const saved = saveReceipt(
      {
        agent: argValue(rest, "--agent") ?? "",
        head: argValue(rest, "--head") ?? "",
        report: reportFile ? readFileSync(reportFile, "utf8") : "",
      },
      { onBranch: (sha) => isOnThisBranch(sha) },
    );
    console.log(
      saved.file ? `review-receipt: saved ${saved.file}` : `- ${saved.problems.join("\n- ")}`,
    );
    return saved.file ? 0 : 1;
  }
  const pr = rest[0] === "--pr" ? Number(rest[1]) : Number.NaN;
  if (command === "post" && Number.isInteger(pr) && pr > 0) {
    const posted = new Set(postedReceipts(pr).map((receipt) => receipt.text.trim()));
    const fresh = localReceipts().flatMap(({ text }) => {
      const receipt = parseReceipt(text);
      if (!receipt || posted.has(text.trim()) || receiptProblems(receipt).length > 0) return [];
      return isOnThisBranch(receipt.head)
        ? [{ text, agent: receipt.agent, head: receipt.head }]
        : [];
    });
    for (const { text, agent, head } of fresh) {
      tracker().putArtifact(pr, `${agent} ${head.slice(0, 12)}`, { body: text, commit_oid: head });
    }
    console.log(`review-receipt: published ${fresh.length} receipt(s) on #${pr}`);
    const run = tracker().dispatchOnMain("reviews.yml", { pr: String(pr) });
    console.log(`review-receipt: judged again at ${run}`);
    return 0;
  }
  console.error(
    "Usage: node scripts/review-receipt.mjs check <file>... | save --agent <name> --head <sha> --report <file> | post --pr <number>",
  );
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
