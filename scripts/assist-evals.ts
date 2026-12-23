/**
 * `pnpm evals:assists [--model <role>] [--out <file>]`: draft a reply to every thread in
 * `evals/assists/threads.json` with the product's own reply prompt (`replyDraftCall`) and grade
 * each against the rubric (`scripts/assist-evals-rubric.mjs`). Run by hand before any change to
 * `src/lib/ai/claude/models.ts` or a reply prompt, and compare with the last run; it calls Claude
 * once per thread, so it needs `ANTHROPIC_API_KEY` and is never part of CI.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { replyDraftCall, type ThreadLine } from "@/lib/ai/assists/inbox";
import { CLAUDE_MODELS } from "@/lib/ai/claude/models";
import { claudeProviderFromEnv } from "@/lib/ai/claude/provider";
import { callStructured } from "@/lib/ai/claude/structured";
import { isOneOf } from "@/lib/platform/is-one-of";
import { keysOf } from "@/lib/platform/typed-record";
import { gradeReply, rubricReport } from "./assist-evals-rubric.mjs";

type EvalThread = {
  id: string;
  window: string;
  facts: string[];
  thread: ThreadLine[];
  expect: { quotes?: string[]; medical?: boolean };
};

async function main(argv: readonly string[]): Promise<number> {
  const value = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const provider = claudeProviderFromEnv();
  if (!provider) {
    console.error("evals:assists needs ANTHROPIC_API_KEY.");
    return 2;
  }
  const { threads }: { threads: EvalThread[] } = JSON.parse(
    readFileSync("evals/assists/threads.json", "utf8"),
  );
  const model = value("--model");
  if (model !== undefined && !isOneOf(keysOf(CLAUDE_MODELS), model)) {
    console.error(`evals:assists: --model is one of ${keysOf(CLAUDE_MODELS).join(", ")}.`);
    return 2;
  }
  const results = [];
  for (const thread of threads) {
    const call = replyDraftCall({
      window: thread.window,
      facts: thread.facts,
      thread: thread.thread,
    });
    const answer = await callStructured(provider, {
      ...call,
      ...(model ? { model } : {}),
    });
    const grade = answer.value
      ? gradeReply(thread.expect, answer.value)
      : { pass: false, why: [`no answer (${answer.outcome})`] };
    results.push({ id: thread.id, grade });
    console.error(`evals:assists: ${thread.id}: ${grade.pass ? "pass" : "FAIL"}`);
  }
  const text = rubricReport(results);
  console.log(text);
  const out = value("--out");
  if (out) writeFileSync(out, `${text}\n`);
  return 0;
}

void main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  },
);
