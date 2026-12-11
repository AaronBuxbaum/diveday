import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { currentBranch } from "./agent-task-state.mjs";

export const DECISION_COLUMNS = ["time", "decision", "why", "evidence", "reversible"];
const USAGE =
  'pnpm task:log "<what was decided>" "<why>" "<evidence: a path, a command or a URL>" <yes|no: reversible>';

export function decisionLogPath(root, branch) {
  const slug = (branch || "detached").replace(/[^\w.-]+/g, "_");
  return path.join(root, ".agent-out", "decisions", `${slug}.tsv`);
}

const oneCell = (value) =>
  String(value)
    .replaceAll(/[\t\r\n]+/g, " ")
    .trim();

export function decisionRow([decision, why, evidence, reversible] = [], now = new Date()) {
  const missing = DECISION_COLUMNS.slice(1).filter(
    (_column, index) => !oneCell([decision, why, evidence, reversible][index] ?? ""),
  );
  if (missing.length > 0) return { error: `missing ${missing.join(", ")}. Usage: ${USAGE}` };
  if (!["yes", "no"].includes(oneCell(reversible).toLowerCase()))
    return { error: `reversible is yes or no, not "${reversible}". Usage: ${USAGE}` };
  return {
    row: [now.toISOString(), decision, why, evidence, reversible.toLowerCase()]
      .map(oneCell)
      .join("\t"),
  };
}

export function logDecision(root, branch, args, now = new Date()) {
  const { row, error } = decisionRow(args, now);
  if (error) return { error };
  const file = decisionLogPath(root, branch);
  mkdirSync(path.dirname(file), { recursive: true });
  if (!existsSync(file)) appendFileSync(file, `${DECISION_COLUMNS.join("\t")}\n`);
  appendFileSync(file, `${row}\n`);
  return { file };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const { file, error } = logDecision(root, currentBranch(root), process.argv.slice(2));
  if (error) {
    console.error(`task:log: ${error}`);
    process.exit(1);
  }
  console.log(`task:log: appended to ${path.relative(root, file)}`);
}
