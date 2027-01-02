import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { SECRET_SHAPED_TEXT } from "./file-follow-up.mjs";
import { tracker } from "./tracker.mjs";

export const ERROR_LABEL = "prod-error";
export const PRIORITIES = ["P0", "P1", "P2", "P3"];
const DEPLOY_GRACE_MS = 60 * 60 * 1000;

const PLAIN_SEGMENT = /^(?:[a-z][a-z-]{0,39}|\[{1,2}(?:\.{3})?\w+\]{1,2}|\([\w-]+\))$/;
const SHOP_PARENTS = new Set(["s", "shop"]);

export function safeRoute(route) {
  const segments = String(route ?? "")
    .split(/[?#]/)[0]
    .split("/")
    .filter(Boolean);
  const safe = segments.map((segment, at) => {
    if (at === 1 && SHOP_PARENTS.has(segments[0])) return "[shopSlug]";
    return PLAIN_SEGMENT.test(segment) ? segment : "[id]";
  });
  return `/${safe.join("/")}`;
}

export function messageShape(message) {
  return String(message ?? "")
    .trim()
    .split("\n")[0]
    .replace(/"[^"]*"/g, '"…"')
    .replace(/\S+@\S+/g, "…")
    .replace(/\b(?=[\w-]*\d)[\w-]{12,}\b/g, "…")
    .replace(/\d+/g, "#");
}

export function errorKey(sighting) {
  const { source, id, event, detail, message, route } = sighting;
  if (source === "sentry" && /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(id ?? "")) return `sentry:${id}`;
  if (source === "log" && /^[a-z][a-z0-9_.]{2,80}$/.test(event ?? "")) {
    if (detail === undefined) return `log:${event}`;
    if (/^[a-z][a-z0-9_./-]{0,80}$/.test(detail)) return `log:${event}:${detail}`;
  }
  if (source === "vercel" && message && route) {
    const hash = createHash("sha256").update(messageShape(message)).digest("hex").slice(0, 12);
    return `vercel:${safeRoute(route)}:${hash}`;
  }
  throw new Error(
    "a sighting is {source: sentry, id} or {source: log, event, detail?} or {source: vercel, route, message}, each with lastSeen",
  );
}

function seenAt(sighting) {
  const at = Date.parse(sighting.lastSeen);
  if (!Number.isFinite(at)) throw new Error("a sighting needs lastSeen as an ISO time");
  return at;
}

const keyLine = (key) => `**Error key:** \`${key}\``;

/** @returns {{ key: string, verdict: string, issue?: number, labels?: string[] }} */
export function verdict(sighting, issues) {
  const key = errorKey(sighting);
  const lastSeen = seenAt(sighting);
  const filed = issues
    .filter((issue) => issue.body.split(/\r?\n/).includes(keyLine(key)))
    .sort((a, b) => b.number - a.number);
  const issue = filed.find((each) => each.state === "OPEN") ?? filed[0];
  if (!issue) return { key, verdict: "new" };
  const known = { key, issue: issue.number };
  if (issue.state === "OPEN") {
    const labels = issue.labels.map((label) => label.name);
    return { ...known, verdict: "open", labels };
  }
  if (issue.stateReason === "not_planned") return { ...known, verdict: "ignored" };
  const regressed = lastSeen > Date.parse(issue.closedAt) + DEPLOY_GRACE_MS;
  return { ...known, verdict: regressed ? "regressed" : "fixed" };
}

/** @type {[string, RegExp][]} */
const PRIVATE_SHAPED_TEXT = [
  ["an email address", /[\w.+-]+@(?!dive\.day\b)[\w-]+\.\w+/i],
  ["a phone number", /\+\d[\d\s().-]{8,}\d|\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/],
  ["an IP address", /\b(?!127\.0\.0\.1\b)\d{1,3}(?:\.\d{1,3}){3}\b/],
  ["an id", /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i],
  ["a token", /\b(?=[\w-]*\d)(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]{24,}\b/],
];

export function privateText(text) {
  const found = PRIVATE_SHAPED_TEXT.filter(([, shape]) => shape.test(text)).map(([name]) => name);
  return SECRET_SHAPED_TEXT.some((shape) => shape.test(text)) ? [...found, "a credential"] : found;
}

export function errorIssue({ sighting, title, explanation, priority }) {
  if (!PRIORITIES.includes(priority)) throw new Error(`--priority is ${PRIORITIES.join(", ")}`);
  if (!title?.trim() || !explanation?.trim()) throw new Error("--title and --body are required");
  const count = Number.isInteger(sighting.count) ? `${sighting.count} times, ` : "";
  const lastSeen = new Date(seenAt(sighting)).toISOString();
  const body = [
    keyLine(errorKey(sighting)),
    `**Seen:** ${count}last at ${lastSeen}`,
    "",
    explanation.trim(),
    "",
  ].join("\n");
  const found = privateText(`${title}\n${body}`);
  if (found.length > 0) {
    throw new Error(`this issue is public and holds ${found.join(", ")}: say it in your own words`);
  }
  return { title: title.trim(), body, labels: [ERROR_LABEL, "bug", priority] };
}

export function createErrorLog(github, options) {
  const issues = () => github.listIssues({ label: ERROR_LABEL, state: "all", limit: 1000 });
  return {
    sort: (sightings) => {
      const filed = issues();
      return sightings.map((sighting) => verdict(sighting, filed));
    },
    file: (draft) => {
      const issue = errorIssue(draft);
      const known = verdict(draft.sighting, issues());
      if (known.verdict !== "new") throw new Error(`already #${known.issue} (${known.verdict})`);
      return github.createIssue(issue, options);
    },
    link: (number, sighting) => {
      const issue = github.getIssue(number);
      if (!issue.labels.some((label) => label.name === ERROR_LABEL)) {
        throw new Error(`#${number} is not labelled ${ERROR_LABEL}`);
      }
      const line = keyLine(errorKey(sighting));
      if (issue.body.split(/\r?\n/).includes(line)) return;
      github.updateIssue(number, { body: `${line}\n${issue.body}` }, options);
    },
    reopen: (sighting) => {
      const known = verdict(sighting, issues());
      if (known.verdict !== "regressed") throw new Error(`${known.key} is ${known.verdict}`);
      const lastSeen = new Date(seenAt(sighting)).toISOString();
      github.updateIssue(known.issue, { state: "open" }, options);
      github.comment(known.issue, `Seen again after the fix, last at ${lastSeen}.`, options);
      return known.issue;
    },
  };
}

const USAGE = `node scripts/prod-errors.mjs sort <sightings.json>
node scripts/prod-errors.mjs file <sighting.json> --title "<text>" --body <file> --priority P2
node scripts/prod-errors.mjs link <sighting.json> --issue <number>
node scripts/prod-errors.mjs reopen <sighting.json>
--dry-run prints each write instead of sending it. See docs/agents/error-routine.md.`;

function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      title: { type: "string" },
      body: { type: "string" },
      priority: { type: "string" },
      issue: { type: "string" },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const [command, file] = positionals;
  if (!file) throw new Error(USAGE);
  const input = JSON.parse(readFileSync(file, "utf8"));
  const log = createErrorLog(tracker(), { dryRun: values["dry-run"] });
  const commands = {
    sort: () => log.sort(input),
    file: () =>
      log.file({
        sighting: input,
        title: values.title,
        explanation: values.body && readFileSync(values.body, "utf8"),
        priority: values.priority,
      }),
    link: () => log.link(values.issue, input),
    reopen: () => log.reopen(input),
  };
  if (!Object.hasOwn(commands, command)) throw new Error(USAGE);
  console.log(JSON.stringify(commands[command]() ?? "done", null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`prod-errors: ${error.message}`);
    process.exitCode = 1;
  }
}
