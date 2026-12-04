#!/usr/bin/env node
// `pnpm verify`: the one "did I break it" command. Full CI remains the gate.
//
//   pnpm verify                     the live worktree (staged, unstaged, untracked): static
//                                   checks, affected units, browser smoke and the highest-ranked
//                                   affected specs (scripts/verify-agent.mjs)
//   pnpm verify --plan              print that selection, run nothing
//   pnpm verify --push [--quick]    a committed HEAD, before a push: regen, lint, typecheck,
//                                   check:repo, guards, units and the specs the diff reaches,
//                                   then a stamp (scripts/verify-push.mjs); `--push --plan`
//                                   prints its steps, `--base-red <file…>` adds named files
//
// One focused test while editing stays `pnpm test <file>`.
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export function route(args) {
  return args.includes("--push")
    ? { mode: "push", args: args.filter((arg) => arg !== "--push") }
    : { mode: "worktree", args };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { mode, args } = route(process.argv.slice(2));
  try {
    if (mode === "push") await (await import("./verify-push.mjs")).main(args);
    else (await import("./verify-agent.mjs")).main(args);
  } catch (error) {
    console.error(`verify: ${error.message}`);
    process.exitCode = 1;
  }
}
