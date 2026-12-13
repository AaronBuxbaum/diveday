import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { declaredBody } from "./staff-page-declaration.mjs";

/**
 * **Every staff page asks whether the slug in the URL is its reader's own shop**: it is a
 * `staffPage` declaration, or calls `requireShopSurface` in the module it renders.
 *
 * The staff shell streams beside the page, not above it, so its own slug check cannot cover
 * the page. A page that resolves its shop from `session.user.shopId` alone renders the
 * reader's own rows under someone else's slug, with every link built from that slug. A text
 * scan, because no type reaches a page that reads nothing; it under-reports rather than
 * over-reports.
 */

export const STAFF_APP = "src/app/shop/[shopSlug]";

export const GATE = /\brequireShopSurface\s*\(/;

/** `source` with its comments out, keeping a `//` straight after a colon (a URL). */
export function stripComments(source) {
  return source.replace(/(^|[^:])\/\/[^\n]*/g, "$1").replace(/\/\*[\s\S]*?\*\//g, "");
}

export function asksTheGate(source) {
  const code = stripComments(source);
  return GATE.test(code) || declaredBody(code) !== null;
}

async function walkPages(directory, found = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) await walkPages(full, found);
    else if (entry.name === "page.tsx") found.push(full);
  }
  return found;
}

/** Every staff page under `root`, and whether it asks the gate. */
export async function staffPageGates(root = process.cwd()) {
  const app = path.join(root, STAFF_APP);
  const rel = (file) => path.relative(app, file).replaceAll(path.sep, "/");
  const pages = [];
  for (const file of (await walkPages(app)).sort()) {
    const source = await readFile(file, "utf8");
    pages.push({ page: rel(file), gated: asksTheGate(source) });
  }
  return pages;
}

export function tenantGateProblems(pages) {
  const problems = [];
  if (pages.length < 40) {
    problems.push(`found only ${pages.length} staff pages under ${STAFF_APP}; the walk is broken`);
  }
  for (const { page, gated } of pages) {
    if (!gated) {
      problems.push(
        `${STAFF_APP}/${page}: nothing here compares the URL slug to the session's shop. Call requireShopSurface — the staff shell streams beside this page and cannot make it for you.`,
      );
    }
  }
  return problems;
}

async function main() {
  const pages = await staffPageGates();
  const problems = tenantGateProblems(pages);
  if (problems.length > 0) {
    console.error(
      `Staff pages that do not gate on the slug:\n${problems.map((p) => `- ${p}`).join("\n")}`,
    );
    process.exit(1);
  }
  console.log(`tenant-gates: ${pages.length} staff pages compare the URL's shop to the session's`);
}

if (import.meta.main) await main();
