#!/usr/bin/env node
// A reviewer agent writes only its own `*.review.test.*` finding tests: a `PreToolUse` hook on
// Write, Edit and NotebookEdit that refuses any other path when the call comes from one.

import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const REVIEWERS = new Set(["security-reviewer", "dive-domain-expert"]);
const REVIEW_TEST = /\.review\.test\.(?:ts|tsx|mjs)$/;

export function reviewerWriteRefusal(payload) {
  const agent = payload?.agent_type;
  if (typeof agent !== "string" || !REVIEWERS.has(agent.split(":").pop() ?? "")) return null;
  const file = payload?.tool_input?.file_path ?? payload?.tool_input?.notebook_path;
  if (typeof file === "string" && REVIEW_TEST.test(file)) return null;
  return `${agent} proves a finding with a test it writes and runs, and edits nothing else: name the file <beside the code>/<name>.review.test.ts (the rubric in docs/agents/review-rubric.md). The implementer turns it into the regression test; ${file ?? "this path"} is not a review test.`;
}

async function main() {
  let payload = "";
  for await (const chunk of process.stdin) payload += chunk;
  const refusal = reviewerWriteRefusal(JSON.parse(payload));
  if (!refusal) return;
  console.error(refusal);
  process.exit(2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch {
    process.exit(0);
  }
}
