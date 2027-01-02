import { runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

function run(command, args, timeoutMs) {
  const result = runBounded(command, args, { stdio: "inherit", timeoutMs });

  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with status ${result.status}.`);
  }
}

// No typecheck here. TypeScript 7's checker peaks near 7.7 GB, and Vercel's 8 GB
// builder SIGKILLed it (exit 137, 2026-11-05). Types are gated by CI on every
// commit, and the deploy gate (below) builds only commits whose CI is green;
// next.config.ts sets `ignoreBuildErrors` on Vercel for the same reason.

// VERCEL_ENV is available only when Vercel's System Environment Variables are enabled.
// Keep previews read-only: schema changes apply only to the production deployment of main.
if (process.env.VERCEL_ENV === "production") {
  // First of all, the deploy gate (scripts/deploy-gate.mjs, H-20261021-deploy-gate-from-first). Once
  // DEPLOY_REQUIRES_GREEN is on, production builds only the commit
  // deploy-gate.yml proved green on main. The Ignored Build Step already
  // cancels a push-triggered build; this catches the paths that skip that
  // step, such as a dashboard "Redeploy", before anything below migrates. Off
  // (the default), it passes every build, as before.
  run("node", ["scripts/deploy-gate.mjs", "check"], SUBPROCESS_TIMEOUTS.nodeScript);
  run("node", ["scripts/prepare-production.mjs"], SUBPROCESS_TIMEOUTS.build);
}

run("pnpm", ["build"], SUBPROCESS_TIMEOUTS.build);
