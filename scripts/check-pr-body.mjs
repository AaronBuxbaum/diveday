#!/usr/bin/env node
// A pull request that touches a safety-critical or security-sensitive path names, in its
// body's "Reviews launched" section, the reviewer agent that path needs.
//
// Why it exists: docs/agents/repo-checks/pr-body.md. It checks that the reviewer is *named* with an answer — "launched" and what it found, or "not
// needed because …" with a reason — never the quality of the review. A reason is a human's to
// judge; "yes" or "n/a" is not one.
//
// It also requires a `Closes #n` for every open issue whose `## Claim` comment names the pull
// request's head branch (`--head`, else `GITHUB_HEAD_REF`, else the current branch). #2241's claim
// said "closes with #2326" in prose; #2326 merged and the issue stayed open and in-progress. The
// tracker is read through scripts/tracker.mjs; when GitHub cannot answer, that half is skipped
// with a warning, never failed.
//
// A receipt of the review answers on its own: the line under "Reviews launched" is then a courtesy.
//
// `reviews-status.mjs` runs these checks for the `Reviews` status; by hand:
//
//   node scripts/check-pr-body.mjs --body-file <path> --base <sha> [--head <branch>] [--pr <n>]
//   node scripts/check-pr-body.mjs --body-file <path> --files <list-file>   (local, a file per line)
//
// With no `--base` and no `--files` it diffs against `origin/main`, which is what a session
// drafting a body wants.
//
// @guard-off reads a pull request's body, so the `Reviews` status runs it

import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { IN_PROGRESS_LABEL, latestClaimIn } from "./claims.mjs";
import {
  isAncestor,
  isOnThisBranch,
  localReceipts,
  postedReceipts,
  RECEIPT_AGENTS,
  receiptsFor,
} from "./review-receipt.mjs";
import { readBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";
import { tracker } from "./tracker.mjs";

/** Never a surface: the PWA web manifest, and copy bundles every pull request edits. */
const NOT_SURFACES = [/^src\/app\/manifest\.ts$/, /^src\/i18n\/locales\//];

/**
 * About a waiver without being one: message bundles and copy resolvers. Tests and fixtures are not
 * exempt (a weakened adversarial case is a safety change); `src/i18n/waiver-labels.ts` is not copy
 * either, it decides whether a standing renders as cleared.
 */
const NOT_WAIVER_LOGIC = [
  /^src\/i18n\/(?!waiver-labels\.ts$)/,
  /^src\/(app|components)\/.*-copy\.tsx?$/,
];

/**
 * Every `src/**` path naming a waiver: the db/lib modules, the shop's waiver actions, the roster
 * and party queues, the paper and counter forms, the diver's signing route, the doctor-referral
 * form under `src/app/waivers/[token]/doctor/`, and their tests. A UI-only change answers "not
 * needed because <reason>".
 */
const WAIVER_SURFACES = {
  test: (file) => file.includes("waiver") && !NOT_WAIVER_LOGIC.some((re) => re.test(file)),
};

/** The security reviewer's waiver modules (their tests are not security surfaces). */
const FEATURE_SAFETY_MODULES =
  /^src\/features\/(?:check-in|aboard-at-sea|guardian[^/]*|course-certified[^/]*|pre-departure[^/]*|staff-gates[^/]*|signatures[^/]*|depth-ceiling[^/]*|requirement[^/]*|bookings|booking-gates[^/]*|course-admission[^/]*|cert-actions[^/]*|card-(?:restore|undo)[^/]*)(?:[./]|$)/;
const FEATURE_SECURITY_MODULES =
  /^src\/features\/(?:auth|authz|auth-secret|session|card-(?:restore|undo)[^/]*|export[^/]*|import[^/]*|payments|waivers?[^/]*)(?:[./]|$)/;

const WAIVER_MODULES = /^src\/(db|lib)\/waivers?[^/]*\.ts$/;

/** The framing of a safety review, named on its "Reviews launched" line (one run, not two: experience over speculative hardening, 2026-11-06). */
export const SAFETY_FRAMINGS = ["dock operator"];

/**
 * The paths each reviewer owns, from AGENTS.md's hard rules and the reviewer agents' own
 * descriptions. Only `src/**`: a document about a manifest is not a manifest. Matched against the
 * lowercased path; a pattern is anything with a `test(path)` method.
 */
export const REVIEWS = [
  {
    agent: "dive-domain-expert",
    framings: SAFETY_FRAMINGS,
    surface:
      "safety-critical (manifests, roll call, readiness, cert gating, medical, waivers, erasure, the booking transaction)",
    patterns: [
      /^src\/features\/check-in[./]/,
      /manifest/,
      /roll-?call/,
      /readiness/,
      /trip-admission/,
      /certification/,
      /cert-?check/,
      /mark-?certified/,
      /medical/,
      /erase|erasure|anonymi[sz]/,
      /^src\/db\/schema\/facts\//,
      /seat-diver/,
      /nitrox/,
      WAIVER_SURFACES,
      FEATURE_SAFETY_MODULES,
      /^src\/features\/cert-scan(?:[./].*)?\.ts$/,
      // Modules that decide a seat's or a signature's standing without naming a waiver or a
      // manifest (reviews 1, 2026-11-01).
      /^src\/(db|lib)\/check-in[^/]*\.ts$/,
      /^src\/(db|lib)\/aboard-at-sea[^/]*\.ts$/,
      /(^|\/)booking-gates[^/]*\.ts$/,
      /(^|\/)course-admission[^/]*\.ts$/,
      /(^|\/)cert-actions[^/]*\.ts$/,
      /^src\/(db|lib)\/guardian[^/]*\.ts$/,
      /^src\/(db|lib)\/course-certified[^/]*\.ts$/,
      /^src\/(db|lib)\/pre-departure[^/]*\.ts$/,
      /(^|\/)staff-gates[^/]*\.ts$/,
      /^src\/features\/(?:boarding\/)?on-this-phone\//,
      /^src\/components\/use-page-answering\.ts$/,
      /^src\/lib\/signatures[^/]*\.ts$/,
      /^src\/lib\/depth-ceiling[^/]*\.ts$/,
      /^src\/lib\/requirement[^/]*\.ts$/,
      /(^|\/)paperwork-actions[^/]*\.tsx?$/,
      /^src\/lib\/assists\/cert-scan[^/]*\.ts$/,
      /^src\/db\/bookings\/[^/]*\.ts$/,
      // A card's Undo returns a verified card to every readiness read, and the window is all
      // that stops a wrongly verified card coming back (reviews 3837, S1).
      /(^|\/)card-(restore|undo)[^/]*\.ts$/,
      /(^|\/)undo-inverses\.ts$/,
      // A medical-screening course form blocks boarding until it is signed (#5169).
      /^src\/(db|lib)\/course-form[^/]*\.ts$/,
    ],
  },
  {
    agent: "security-reviewer",
    surface:
      "security-sensitive (auth, tokens, personal or medical data, waivers, payments, webhooks, export/import)",
    patterns: [
      /^src\/proxy\.ts$/,
      /^src\/lib\/(auth|authz|auth-secret|session)\.ts$/,
      /account-tokens|user-accounts/,
      /\[token\]\/(actions|route|page|layout)\.tsx?$/,
      /^src\/app\/(invite|claim)\//,
      /^src\/(db|lib)\/(export|import)[^/]*\.ts$/,
      /^src\/db\/export\/[^/]*\.ts$/,
      /^src\/features\/backup-export[./]/,
      /^src\/app\/api\/cron\/(backup-export|platform-backup)\//,
      /^src\/db\/schema\/(accounts|core|waivers|certifications|erasure|activity)\.ts$/,
      /(^|\/)card-(restore|undo)[^/]*\.ts$/,
      /(^|\/)undo-inverses\.ts$/,
      /medical/,
      /erase|erasure|anonymi[sz]/,
      /^src\/db\/schema\/facts\//,
      WAIVER_MODULES,
      FEATURE_SECURITY_MODULES,
      /^src\/lib\/payments\//,
      /^src\/app\/api\/webhooks\//,
    ],
  },
];

/**
 * Screens a safety reader works from, where a page captured empty proves nothing (issues #3650,
 * #3686): a departure's page and roster, its arrivals desk, log, manifest, print and prep sheets,
 * the diver record, roll call, check-in, readiness, waiver, medical and nitrox screens, and the
 * shared components that draw them. A change to one names, under "## Seen filled in", the filled
 * state it was seen in, or why it has none. Tests, copy bundles and the PWA manifest are not
 * screens.
 */
const SEEN_FILLED_SCREENS = [
  /^src\/app\/.*\/trips\/\[id\]\/(page\.tsx$|_components\/|_arrivals\/|log\/|manifest\/|print\/|prep\/)/,
  /^src\/app\/.*\/divers\/\[personid\]\//,
  /^src\/(app|components)\/.*(readiness|waiver|medical|manifest|roll-?call|check-?in|arrival|nitrox)/,
];

/** The changed screens that need a "Seen filled in" answer. */
export function seenFilledScreens(files) {
  return files.filter((file) => {
    if (!/^src\/(app|components)\//.test(file) || NOT_SURFACES.some((re) => re.test(file))) {
      return false;
    }
    if (/\.(test|spec)\.tsx?$/.test(file) || /(^|\/)(e2e|__snapshots__)\//.test(file)) return false;
    if (!/\.tsx$/.test(file) || /-copy\.tsx$/.test(file)) return false;
    const lower = file.toLowerCase();
    return SEEN_FILLED_SCREENS.some((re) => re.test(lower));
  });
}

/** The body's "Seen filled in" section, HTML comments removed; null when there is none. */
export function seenFilledSection(body) {
  let text = String(body ?? "").replace(/\r\n/g, "\n");
  for (let before = ""; before !== text; ) {
    before = text;
    text = text.replace(/<!--[\s\S]*?-->/g, "");
  }
  const match = text.match(/^##\s+Seen filled in[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/im);
  return match ? match[1] : null;
}

/** Words that name a screen a safety reader works from, or the capture of one. */
const SCREEN_WORDS =
  /\b(log|manifest|roster|roll ?call|check-?in|arrivals?|desk|readiness|waiver|medical|nitrox|fill|record|print|prep|sheet|page|screen|tab|capture|snapshot|screenshot)s?\b|\.png\b/i;

/**
 * An answer says something and names what it saw: a screen (by its word or a changed file's
 * component name) or the reason there is no filled state ("no filled state because …"). Not
 * empty, not "n/a", "none", "yes" or "no" alone, and not "looked fine" with no screen in it.
 */
export function seenFilledAnswered(section, screens = []) {
  if (section === null) return false;
  const text = stripTags(section).replace(/\s+/g, " ").trim();
  if (text.length < 12 || /^(n\/?a|none|yes|no|todo|tbd)\.?$/i.test(text)) return false;
  if (/\bno filled state because\s+\S/i.test(text)) return true;
  if (SCREEN_WORDS.test(text)) return true;
  return screens.some((file) => {
    const name = file
      .split("/")
      .pop()
      .replace(/\.tsx$/, "");
    return name.length > 3 && name !== "page" && text.includes(name);
  });
}

/**
 * The path the reviewer patterns read: lowercased, with the area folder of `src/features`,
 * `src/lib` or `src/db` left out, so `src/features/certifications/cert-scan.ts` reads as
 * `src/features/cert-scan.ts` and `src/db/certifications/card-columns.ts` as `src/db/card-columns.ts`. The area names
 * a part of the shop; a pattern is about the concept, and an area called `waivers` must not make
 * every file in it a waiver surface (ADR 20261121-feature-areas).
 */
export function reviewPath(file) {
  return file
    .toLowerCase()
    .replace(/^src\/features\/[^/]+\/(?=[^/])/, "src/features/")
    .replace(/^src\/(lib|db)\/(?!schema\/|seed\/|export\/)[^/]+\/(?=[^/])/, "src/$1/");
}

/** For each reviewer, the changed paths that need it. Reviewers with none are left out. */
export function reviewsNeeded(files) {
  const needed = [];
  for (const review of REVIEWS) {
    const hits = files.filter((file) => {
      if (!file.startsWith("src/") || NOT_SURFACES.some((re) => re.test(file))) return false;
      const lower = reviewPath(file);
      return review.patterns.some((re) => re.test(lower));
    });
    if (hits.length > 0) needed.push({ ...review, files: hits });
  }
  return needed;
}

/** The body's "Reviews launched" section, HTML comments removed; null when there is none. */
export function reviewsSection(body) {
  let text = String(body ?? "").replace(/\r\n/g, "\n");
  // Strip until no comment is left: a comment whose removal exposes another is not a comment.
  for (let before = ""; before !== text; ) {
    before = text;
    text = text.replace(/<!--[\s\S]*?-->/g, "");
  }
  const match = text.match(/^##\s+Reviews[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m);
  return match ? match[1] : null;
}

/**
 * Whether `section` names `agent` with an answer: the line starts with the agent's name and says it
 * was "launched" (and not that it was not, skipped or out of time), or that it was "not needed
 * because" something. "yes", "n/a" and the template's placeholder all passed before 2026-10-12.
 */
export function reviewAnswered(section, agent) {
  return reviewAnswers(section, agent).length > 0;
}

export function reviewLaunched(section, agent) {
  return reviewAnswers(section, agent).some((answer) => answer.ran);
}

/** Drops HTML tags until none is left, so `<<b>b>` cannot leave a tag behind. */
function stripTags(text) {
  let previous;
  let current = text;
  do {
    previous = current;
    current = current.replace(/<[^>]*>/g, "");
  } while (current !== previous);
  return current;
}

const NEGATED = /\b(?:not|never|skipped|skip|no time)\b|n['\u2019]t\b/i;

/**
 * Each line of `section` that starts with `agent` and answers, as { label, ran, text }: `label` is
 * the parenthesised framing right after the name, `ran` whether it says launched. Read on
 * HTML-stripped text with code fences dropped, so nothing that does not render counts.
 */
function reviewAnswers(section, agent) {
  const answers = [];
  const text = String(section ?? "").replace(/^\s*(```|~~~)[\s\S]*?(?:^\s*\1.*$|(?![\s\S]))/gm, "");
  for (const raw of text.split("\n")) {
    const line = stripTags(raw)
      .replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)?[`*_]*/, "")
      .toLowerCase();
    if (!line.startsWith(agent) || /^[\w-]/.test(line.slice(agent.length))) continue;
    let rest = line
      .slice(agent.length)
      .replace(/^[`*_]+/, "")
      .trimStart();
    const labelled = rest.match(/^\(([^)]*)\)/);
    const label = labelled ? labelled[1].trim() : "";
    if (labelled) rest = rest.slice(labelled[0].length);
    const answer = rest
      .replace(/[`*_:|—–-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (/^not needed because\b\s*\S{2,}/.test(answer)) {
      answers.push({ label, ran: false, text: answer });
    } else {
      const launch = /\blaunched\b/.exec(answer);
      // The launch claim ends at "launched". Later findings and verification
      // limits may honestly say "not repeated" or "browser checks skipped".
      if (launch && !NEGATED.test(answer.slice(0, launch.index))) {
        answers.push({ label, ran: true, text: answer });
      }
    }
  }
  return answers;
}

/**
 * Whether `section` records one run of `agent` per framing, each on its own answered line whose
 * label, right after the name, is that framing; or a single "not needed because" line and nothing
 * else for the agent. Identical lines count once, a label naming two framings counts for neither.
 */
export function framedReviewsAnswered(section, agent, framings) {
  const answers = reviewAnswers(section, agent);
  if (answers.length === 1 && !answers[0].ran) return true;
  const runs = answers.filter((answer) => answer.ran);
  if (runs.length < answers.length) return false;
  return framings.every((framing) => runs.some((run) => run.label === framing));
}

/**
 * The open issues whose newest `## Claim` names `head` as its branch or as one of its aliases
 * (`(assembled into X)`, `(sub-branch Y)`), from issues labelled in-progress (a claim always
 * carries the label; one whose label expired is not a live claim).
 */
export function issuesClaimedBy(issues, head) {
  if (!head) return [];
  return (issues ?? [])
    .filter((issue) => latestClaimIn(issue.comments)?.branches?.includes(head))
    .map((issue) => issue.number);
}

/** The issue numbers `body` closes with a GitHub closing keyword. */
export function closedByBody(body) {
  const keyword = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/gi;
  return new Set([...String(body ?? "").matchAll(keyword)].map((match) => Number(match[1])));
}

/** A sentence for each claimed issue the body does not close. */
export function closesProblems({ body, claimed, head }) {
  const closed = closedByBody(body);
  return claimed
    .filter((number) => !closed.has(number))
    .map(
      (number) =>
        `Issue #${number} is claimed by this branch (\`${head}\`) and the body does not close it. Add "Closes #${number}" on its own line under "## Follow-ups filed", or, if this pull request does not finish it, post a fresh claim naming the branch that will.`,
    );
}

/**
 * A sentence for each receipt agent the body says was launched with no receipt for a commit in
 * this history (docs/agents/review-rubric.md).
 */
export function receiptLineProblems(section, receipts, onBranch, isOlder) {
  const problems = [];
  for (const agent of Object.keys(RECEIPT_AGENTS)) {
    if (!reviewAnswers(section, agent).some((answer) => answer.ran)) continue;
    const { accepted, setAside } = receiptsFor(agent, receipts, onBranch, isOlder);
    if (accepted.length > 0) continue;
    const why = setAside.length > 0 ? ` Set aside: ${setAside.join(" | ")}.` : "";
    problems.push(
      `The "## Reviews launched" section says \`${agent}\` was launched, and no receipt of that review reaches this check.${why} Save the reviewer's report to a file and run "node scripts/review-receipt.mjs save --agent ${agent} --head <reviewed sha> --report <file>" (the SubagentStop hook does this only when "pnpm agent:doctor" says the hooks checkout wires it), then "node scripts/review-receipt.mjs post --pr <number>".`,
    );
  }
  return problems;
}

/** Whether a receipt that counts for this branch shows `agent` ran. */
export function reviewReceived(agent, receipts, onBranch, isOlder) {
  return receiptsFor(agent, receipts ?? [], onBranch, isOlder).accepted.length > 0;
}

/**
 * Every problem with this body for this diff, as sentences. Empty means it passes. With
 * `receipts`, a "launched" line also needs a receipt `receiptsFor` accepts, and such a receipt
 * answers with no line at all.
 */
export function bodyProblems({ body, files, receipts, onBranch = (_sha) => false, isOlder }) {
  const problems = [];
  if (receipts) {
    problems.push(...receiptLineProblems(reviewsSection(body), receipts, onBranch, isOlder));
  }
  const screens = seenFilledScreens(files);
  if (screens.length > 0 && !seenFilledAnswered(seenFilledSection(body), screens)) {
    const shown = screens.slice(0, 5).join(", ");
    const more = screens.length > 5 ? ` and ${screens.length - 5} more` : "";
    problems.push(
      `This pull request changes a safety screen (${shown}${more}) and its "## Seen filled in" section says nothing. Name the filled state you saw it in (a seeded departure with a roll call, a snapshot, a signed waiver, a medical flag) and the capture, or write why it has none: "no filled state because <reason>". A screen captured only empty proves nothing (.agents/skills/e2e-and-visual/captures.md).`,
    );
  }
  const needed = reviewsNeeded(files);
  if (needed.length === 0) return problems;
  const section = reviewsSection(body);
  for (const review of needed) {
    if (reviewReceived(review.agent, receipts, onBranch, isOlder)) continue;
    const answered = review.framings
      ? framedReviewsAnswered(section, review.agent, review.framings)
      : reviewAnswered(section, review.agent);
    if (section !== null && answered) continue;
    const shown = review.files.slice(0, 5).join(", ");
    const more = review.files.length > 5 ? ` and ${review.files.length - 5} more` : "";
    const touches = `This pull request touches ${review.surface} paths (${shown}${more})`;
    const skip = `"\`${review.agent}\`: not needed because <reason>"`;
    problems.push(
      review.framings
        ? `${touches}, and its "## Reviews launched" section does not record ${review.framings.length} answered \`${review.agent}\` runs, one line each framed as ${review.framings.map((f) => `"${f}"`).join(" and ")}. Launch them in parallel on the diff and write one line per run, ${review.framings.map((f) => `"- \`${review.agent}\` (${f}): launched; found …"`).join(" and ")}, or write ${skip}.`
        : `${touches}, and its "## Reviews launched" section does not name \`${review.agent}\` with an answer. Launch it on the diff and write what it found, or write ${skip}.`,
    );
  }
  return problems;
}

/** The git arguments listing changed paths; no rename detection, so a moved file lists both ends. */
export function changedFilesArgs(base) {
  return ["diff", "--name-only", "--no-renames", `${base ?? "origin/main"}...HEAD`];
}

/** @param {{ base?: string, filesFile?: string }} source */
export function changedFiles({ base, filesFile }) {
  if (filesFile) {
    return readFileSync(filesFile, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  }
  const output = readBounded("git", changedFilesArgs(base), {
    encoding: "utf8",
    timeoutMs: SUBPROCESS_TIMEOUTS.git,
  });
  return String(output).split("\n").filter(Boolean);
}

function currentBranch() {
  try {
    return String(
      readBounded("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
        encoding: "utf8",
        timeoutMs: SUBPROCESS_TIMEOUTS.git,
      }),
    ).trim();
  } catch {
    return "";
  }
}

/** Issues claimed by `head`, or null (with a warning) when GitHub cannot answer. */
export function claimedIssues(head) {
  try {
    const issues = tracker().listIssues({ label: IN_PROGRESS_LABEL, comments: true });
    return issuesClaimedBy(issues, head);
  } catch (error) {
    console.warn(
      `pr-body: could not read claims from GitHub, Closes check skipped — ${error.message}`,
    );
    return null;
  }
}

/** Receipts posted on `pr`, or none (with a warning) when GitHub cannot answer. */
function receiptsPostedOn(pr) {
  try {
    return postedReceipts(pr);
  } catch (error) {
    console.warn(`pr-body: could not read review receipts on #${pr} — ${error.message}`);
    return [];
  }
}

function argValue(args, name) {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const bodyFile = argValue(args, "--body-file");
  if (!bodyFile) {
    console.error(
      "Usage: node scripts/check-pr-body.mjs --body-file <path> [--base <sha> | --files <path>] [--head <branch>] [--pr <number>]",
    );
    process.exit(2);
  }
  const body = readFileSync(bodyFile, "utf8");
  const files = changedFiles({
    base: argValue(args, "--base"),
    filesFile: argValue(args, "--files"),
  });
  const head = argValue(args, "--head") || process.env.GITHUB_HEAD_REF || currentBranch();
  const claimed = head && head !== "HEAD" ? claimedIssues(head) : [];
  const pr = Number(argValue(args, "--pr"));
  const receipts = [
    ...localReceipts(),
    ...(Number.isInteger(pr) && pr > 0 ? receiptsPostedOn(pr) : []),
  ];
  const problems = [
    ...bodyProblems({
      body,
      files,
      receipts,
      onBranch: (sha) => isOnThisBranch(sha),
      isOlder: (older, newer) => isAncestor(older, newer),
    }),
    ...closesProblems({ body, claimed: claimed ?? [], head }),
  ];
  if (problems.length > 0) {
    console.error(`Pull request body:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    console.error(
      "The section is in .github/pull_request_template.md; why: docs/agents/repo-checks/pr-body.md.",
    );
    process.exit(1);
  }
  const needed = reviewsNeeded(files).map((review) => review.agent);
  console.log(
    needed.length > 0
      ? `pr-body: ${needed.join(" and ")} named for ${files.length} changed files`
      : `pr-body: none of ${files.length} changed files needs a reviewer agent`,
  );
  if (claimed) {
    console.log(
      `pr-body: ${claimed.length} issue(s) claimed by \`${head}\`, each closed by the body`,
    );
  }
}
