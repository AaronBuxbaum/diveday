// Every relative Markdown link in the docs resolves to a file, and every `#anchor` to a heading in it.
// Every backticked `src/`, `scripts/` or `e2e/` path in a living doc names something in the tree:
// a doc that describes deleted code answers "is X shipped?" with a wrong yes. Records of a past
// moment (ADRs, dated canvases and audits, human decisions) keep the paths they had. A worker's build spec and a follow-up list never live in docs/.
//
// @guard docs
// @rule docs

import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const markdownLink = /(?<!!)\[[^\]]+\]\(([^)]+)\)/g;
const headingLine = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;

async function walk(relativeDirectory) {
  const entries = await readdir(path.join(ROOT, relativeDirectory), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relativePath = path.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(relativePath)));
    else if (entry.name.endsWith(".md")) files.push(relativePath);
  }
  return files;
}

function targetPath(source, rawTarget) {
  const target = rawTarget.split("#", 1)[0].split("?", 1)[0];
  if (
    !target ||
    target.startsWith("http://") ||
    target.startsWith("https://") ||
    target.startsWith("mailto:")
  )
    return null;
  return path.normalize(path.join(path.dirname(source), decodeURIComponent(target)));
}

/**
 * GitHub's heading-anchor slug: strip inline markup, drop everything that is not
 * alphanumeric/space/hyphen/underscore, lowercase, then spaces to hyphens. A doc
 * link to `roadmap.md#gift-cards` is as broken as one to a deleted file — it
 * lands the next agent at the top of a long page with no clue what it wanted —
 * so both are the same failure here.
 */
function anchorSlug(headingText) {
  return headingText
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_~]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N} \-_]/gu, "")
    .trim()
    .replace(/ /g, "-");
}

function anchorsIn(contents) {
  const anchors = new Set();
  let inFence = false;
  for (const line of contents.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const heading = headingLine.exec(line);
    if (heading) anchors.add(anchorSlug(heading[2]));
    // Explicit HTML anchors (`<a id="...">` / `<a name="...">`) count too.
    for (const explicit of line.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) anchors.add(explicit[1]);
  }
  return anchors;
}

/** Docs that record a moment: their paths are history, not claims about today's tree. */
const RECORD =
  /^docs\/(?:architecture\/decisions|design\/canvases|engineering\/audits|product\/human-decisions)\//;
const codePath = /`((?:src|scripts|e2e)\/[^`\s]+)`/g;
/** A placeholder, a glob or an elision is a pattern, not a path. */
const pattern = /[*<>{}…$]|\.\.\./;

export function backtickedPaths(contents) {
  const paths = [];
  const prose = contents.replace(/^\s*(```|~~~)[\s\S]*?^\s*\1[^\n]*$/gm, "");
  for (const match of prose.matchAll(codePath)) {
    let raw = match[1].replace(/(?::\d+(?:-\d+)?|#.*)$/, "").replace(/[.,;:]+$/, "");
    const unbalanced = () => raw.split(")").length > raw.split("(").length;
    while (raw.endsWith(")") && unbalanced()) raw = raw.slice(0, -1);
    if (!pattern.test(raw)) paths.push(raw);
  }
  return paths;
}

/** Build output a doc may name: the root-anchored folders `.gitignore` lists. */
const ignored = (await readFile(path.join(ROOT, ".gitignore"), "utf8").catch(() => ""))
  .split("\n")
  .filter((line) => /^\/[\w.-]+\/[\w./-]*$/.test(line.trim()))
  .map((line) => line.trim().slice(1));

async function existsInTree(relative) {
  if (ignored.some((prefix) => relative.startsWith(prefix))) return true;
  for (const candidate of [
    relative,
    ...[".ts", ".tsx", ".mjs", ".js", "/index.ts"].map((ext) => relative.replace(/\/$/, "") + ext),
  ]) {
    try {
      await access(path.join(ROOT, candidate));
      return true;
    } catch {}
  }
  return false;
}

const broken = [];
const files = [
  "README.md",
  "AGENTS.md",
  ...(await walk("docs")),
  ...(await walk(".claude/skills")),
  ...(await walk(".agents/skills")),
  "CLAUDE.md",
  ...(await walk(".claude/rules")),
];

const contentsByFile = new Map();
for (const file of files) {
  contentsByFile.set(file, await readFile(path.join(ROOT, file), "utf8"));
}
const anchorsByFile = new Map();
function anchorsFor(file) {
  if (!anchorsByFile.has(file)) anchorsByFile.set(file, anchorsIn(contentsByFile.get(file)));
  return anchorsByFile.get(file);
}

let anchorLinks = 0;
for (const file of files) {
  for (const match of contentsByFile
    .get(file)
    .replace(/^\s*(```|~~~)[\s\S]*?^\s*\1[^\n]*$/gm, "")
    .matchAll(markdownLink)) {
    const raw = match[1];
    const target = targetPath(file, raw);
    if (!target) continue;
    try {
      await access(path.join(ROOT, target));
    } catch {
      broken.push(`${file}: ${raw} -> ${target}`);
      continue;
    }
    const fragment = raw.split("#").slice(1).join("#");
    // Only Markdown targets we already read have anchors to verify.
    if (!fragment || !contentsByFile.has(target)) continue;
    anchorLinks += 1;
    if (!anchorsFor(target).has(decodeURIComponent(fragment))) {
      broken.push(`${file}: ${raw} -> no heading "#${fragment}" in ${target}`);
    }
  }
}

let codePaths = 0;
for (const file of files) {
  if (RECORD.test(file.split(path.sep).join("/"))) continue;
  for (const raw of new Set(backtickedPaths(contentsByFile.get(file)))) {
    codePaths += 1;
    if (!(await existsInTree(raw))) broken.push(`${file}: \`${raw}\` is not in the tree`);
  }
}

const SPEC_TEMPLATE = "docs/agents/spec-template.md";
const SPEC_HEADINGS = ["## Files owned", "## Done when", "## Hand back"];
for (const file of files) {
  const posix = file.split(path.sep).join("/");
  if (!posix.startsWith("docs/") || posix === SPEC_TEMPLATE) continue;
  const lines = new Set(
    contentsByFile
      .get(file)
      .split("\n")
      .map((line) => line.trim()),
  );
  if (SPEC_HEADINGS.every((heading) => lines.has(heading)))
    broken.push(
      `${file}: a worker's build spec (${SPEC_TEMPLATE}); save it beside the run's notes, in the scratchpad, not in docs/`,
    );
}

const FOLLOW_UP_HEADING = /^#{2,6}\s+(?:follow-ups?|todo|open questions)\s*$/i;
for (const file of files) {
  const posix = file.split(path.sep).join("/");
  if (!posix.startsWith("docs/")) continue;
  const heading = contentsByFile
    .get(file)
    .split("\n")
    .find((line) => FOLLOW_UP_HEADING.test(line.trim()));
  if (heading)
    broken.push(
      `${file}: "${heading.trim()}" — a follow-up is a needs-triage issue (node scripts/file-follow-up.mjs), never a doc section; file each item and link the issue`,
    );
}

if (broken.length > 0) {
  console.error(
    `Broken internal documentation links or misplaced docs:\n${broken.map((item) => `- ${item}`).join("\n")}`,
  );
  process.exit(1);
}

console.log(
  `docs: ${files.length} Markdown files have valid internal links (${anchorLinks} with a verified heading anchor) and ${codePaths} code paths that exist`,
);
