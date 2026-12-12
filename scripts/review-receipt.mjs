#!/usr/bin/env node
// A review by a receipt agent is a file, not a claim: `.agent-out/reviews/<head>/<agent>.md`, its
// header naming the agent, the reviewed commit and the verdict, its body the report in the shape
// docs/agents/review-rubric.md sets. The SubagentStop hook (`save-review-receipt.mjs`) writes it;
// `check-pr-body.mjs` accepts a "launched" line only with one; `post` copies it to the pull request
// so CI and the owner read the same file.
//
//   node scripts/review-receipt.mjs check <file>...
//   node scripts/review-receipt.mjs post --pr <number>

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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

const SHA = /^[0-9a-f]{40}$/;

function sections(report) {
  const found = {};
  let current = null;
  for (const line of report.split("\n")) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      current = heading[1].toLowerCase();
      found[current] = [];
    } else if (current) {
      found[current].push(line);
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
    .filter(Boolean)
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
  if (!VERDICTS.includes(verdict)) {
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

/** The receipts saved under `dir`, each `{ source, text }`. */
export function localReceipts(dir = RECEIPTS_DIR) {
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

/** The receipts posted as comments on pull request `pr`. */
export function postedReceipts(pr, read = tracker()) {
  return read
    .listComments(pr)
    .filter((comment) => comment.body.startsWith(RECEIPT_MARKER))
    .map((comment, index) => ({ source: `comment ${index + 1} on #${pr}`, text: comment.body }));
}

/** Whether commit `sha` is HEAD or one of its ancestors. */
export function isAncestorOfHead(sha, cwd = process.cwd()) {
  if (!SHA.test(sha)) return false;
  const result = runBounded("git", ["merge-base", "--is-ancestor", sha, "HEAD"], {
    cwd,
    encoding: "utf8",
    timeoutMs: SUBPROCESS_TIMEOUTS.git,
  });
  return result.status === 0;
}

/**
 * The valid receipts among `found` for `agent` whose reviewed commit is in this history, and the
 * reasons the others were set aside.
 */
export function receiptsFor(agent, found, isAncestor) {
  const accepted = [];
  const setAside = [];
  for (const { source, text } of found) {
    const receipt = parseReceipt(text);
    if (receipt?.agent !== agent) continue;
    const problems = receiptProblems(receipt);
    if (problems.length > 0) setAside.push(`${source}: ${problems.join("; ")}`);
    else if (!isAncestor(receipt.head)) {
      setAside.push(
        `${source}: reviewed ${receipt.head.slice(0, 12)}, which is not in this branch's history`,
      );
    } else accepted.push(receipt);
  }
  return { accepted, setAside };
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
  const pr = rest[0] === "--pr" ? Number(rest[1]) : Number.NaN;
  if (command === "post" && Number.isInteger(pr) && pr > 0) {
    const posted = new Set(postedReceipts(pr).map((receipt) => receipt.text.trim()));
    const fresh = localReceipts().filter(
      (receipt) =>
        !posted.has(receipt.text.trim()) &&
        receiptProblems(parseReceipt(receipt.text)).length === 0 &&
        isAncestorOfHead(parseReceipt(receipt.text).head),
    );
    for (const receipt of fresh) tracker().comment(pr, receipt.text);
    console.log(`review-receipt: posted ${fresh.length} receipt(s) to #${pr}`);
    return 0;
  }
  console.error("Usage: node scripts/review-receipt.mjs check <file>... | post --pr <number>");
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
