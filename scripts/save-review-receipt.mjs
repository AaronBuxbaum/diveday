#!/usr/bin/env node
// A SubagentStop hook that saves a receipt agent's report as `.agent-out/reviews/<sha>/<agent>.md`,
// and sends the agent back once when its report misses docs/agents/review-rubric.md. Fails open.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { RECEIPT_AGENTS, RECEIPTS_DIR, renderReceipt, reportProblems } from "./review-receipt.mjs";
import { readBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

/** The report a subagent handed back: its last SubagentHandback message, else its closing text. */
export function handedBackReport(transcript, lastMessage) {
  /** @type {string | null} */
  let report = null;
  for (const line of String(transcript ?? "").split("\n")) {
    if (!line.includes("SubagentHandback")) continue;
    try {
      const content = JSON.parse(line)?.message?.content ?? [];
      for (const part of Array.isArray(content) ? content : []) {
        if (part?.type === "tool_use" && part.name === "SubagentHandback") {
          report = String(part.input?.message ?? report ?? "");
        }
      }
    } catch {}
  }
  return report ?? String(lastMessage ?? "");
}

const COMMIT = /\b[0-9a-f]{40}\b/;

function promptOf(transcript) {
  for (const line of String(transcript ?? "").split("\n")) {
    try {
      const entry = JSON.parse(line);
      if (entry?.type !== "user") continue;
      const content = entry.message?.content;
      return Array.isArray(content)
        ? content.map((part) => (part?.type === "text" ? part.text : "")).join("\n")
        : String(content ?? "");
    } catch {}
  }
  return "";
}

/** The commit the reviewer was told to review: the sha its prompt names, else its report's, else HEAD. */
export function reviewedCommit(transcript, report, head) {
  return promptOf(transcript).match(COMMIT)?.[0] ?? String(report).match(COMMIT)?.[0] ?? head;
}

/** What the hook does with a payload: `{ write: { file, text } }`, `{ refuse }` or `{}`. */
export function decide(payload, { head, transcript }) {
  const agent = payload?.agent_type;
  if (!RECEIPT_AGENTS[agent] || !/^[0-9a-f]{40}$/.test(head ?? "")) return {};
  const report = handedBackReport(transcript, payload.last_assistant_message);
  const problems = reportProblems(agent, report);
  if (problems.length > 0) {
    if (payload.stop_hook_active) return {};
    return {
      refuse: `Your report is the review receipt and misses docs/agents/review-rubric.md:\n- ${problems.join("\n- ")}\nSend the whole report again in that shape.`,
    };
  }
  const cwd = payload.cwd ?? process.cwd();
  const reviewed = reviewedCommit(transcript, report, head);
  return {
    write: {
      file: path.join(cwd, RECEIPTS_DIR, reviewed, `${agent}.md`),
      text: renderReceipt({ agent, head: reviewed, report }),
    },
  };
}

function readTranscript(file) {
  try {
    return file ? readFileSync(file, "utf8") : "";
  } catch {
    return "";
  }
}

async function main() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const payload = JSON.parse(input);
  if (!RECEIPT_AGENTS[payload.agent_type]) return;
  const head = String(
    readBounded("git", ["rev-parse", "HEAD"], {
      cwd: payload.cwd ?? process.cwd(),
      encoding: "utf8",
      timeoutMs: SUBPROCESS_TIMEOUTS.git,
    }),
  ).trim();
  const outcome = decide(payload, {
    head,
    transcript: readTranscript(payload.agent_transcript_path),
  });
  if (outcome.write) {
    mkdirSync(path.dirname(outcome.write.file), { recursive: true });
    writeFileSync(outcome.write.file, outcome.write.text);
  }
  if (outcome.refuse) {
    console.error(outcome.refuse);
    process.exit(2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch {
    process.exit(0);
  }
}
