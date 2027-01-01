import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A Playwright `-g` source for one test title: its literal text, `${scheme}` as the light run
 * and any other template hole as anything.
 */
function titlePattern(title) {
  return title
    .replace(/\\(["'`\\])/g, "$1")
    .split(/(\$\{[^}]*\})/)
    .map((piece) =>
      /^\$\{scheme\}$/.test(piece) ? "light" : /^\$\{/.test(piece) ? ".*" : escapeRegex(piece),
    )
    .join("");
}

/**
 * The `-g` argument that runs `titles` in light mode only (a dark capture is the same test
 * under another `describe`, and CI's reg-suit run has both): any of the titles, none under a
 * `dark mode` describe. Null for no titles.
 */
export function captureGrep(titles) {
  if (titles.length === 0) return null;
  return `^(?!.*dark mode).*(?:${titles.map(titlePattern).join("|")})`;
}

/** Recorded CI milliseconds for the light-mode run of each title, from the `visual` record. */
export function captureMs(titles, root = ROOT) {
  let record = {};
  try {
    record =
      JSON.parse(readFileSync(path.join(root, "scripts/e2e-durations.json"), "utf8")).visual ?? {};
  } catch {}
  let total = 0;
  for (const title of titles) {
    const own = new RegExp(`(?:^| › )${titlePattern(title)}$`);
    for (const [key, ms] of Object.entries(record)) {
      if (!key.includes("dark mode") && own.test(key)) total += ms;
    }
  }
  return total;
}
