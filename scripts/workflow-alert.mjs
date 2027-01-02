// One issue per red scheduled workflow, opened on the first red run, commented on each red run
// after it, and closed by the first green one (test review 2026-10-14, decision 5).
//
// The nightly one-day simulation failed 27 of 30 nights, four weeks in a row, and nobody was told:
// a scheduled run's failure email goes to whoever last edited the cron line, and nobody reads a
// workflow's run list. `durations-refresh` had run once, red. So each workflow here ends with this
// step, and its state lives where a human already looks: the issue tracker.
//
//   node scripts/workflow-alert.mjs --workflow simulate-day --outcome failure --run-url <url>
//   node scripts/workflow-alert.mjs --workflow simulate-day --outcome success --run-url <url>
//
// The issue is found by the `ci-red` label and its exact title, so a renamed issue stops being
// this workflow's alert rather than being edited by it. The body is a `needs-triage` follow-up in
// the shape docs/agents/issue-tracker.md requires and `pnpm check:follow-ups` scans daily — a
// malformed one reddens that scan for everyone — so it is composed by `renderFollowUpBody` and
// checked by `findIssueProblems` before it is filed, and refused when the check says no.
// `--dry-run` prints every request and sends none.

import process from "node:process";

import { findIssueProblems, LABEL as TRIAGE_LABEL } from "./check-follow-ups.mjs";
import { renderFollowUpBody } from "./file-follow-up.mjs";
import { tracker as defaultTracker } from "./tracker.mjs";

/** The label every alert issue carries, beside `needs-triage`. */
export const ALERT_LABEL = "ci-red";

/** The workflows that alert, keyed by their file name without `.yml`. */
export const ALERTS = {
  "mobile-behavior": {
    title: "Fix the nightly mobile behavior run, which is red on main",
    kind: "risk",
    effort: "S",
    touches: [
      ".github/workflows/mobile-behavior.yml",
      "e2e/mobile-behavior.spec.ts",
      "playwright.mobile.config.ts",
    ],
    noticed:
      "The scheduled mobile behavior run failed on main. Its touch Chromium and mobile WebKit journeys cover public booking, guardian waiver signing, navigation and offline manifest persistence and reconciliation. While it is red those mobile engine contracts are unverified. Each red run adds its evidence; the first green run closes this issue.",
    why: "The nightly lane found this outside a feature change. Read the trace to distinguish an application regression from a test that missed an intended flow change or a browser installation failure.",
    proposed:
      "Read the failing step and download mobile-behavior-evidence. Reproduce with the mobile config and fix the failing behavior or stale locator. Do not widen timeouts, add retries or replace touch events with clicks.",
    prompt:
      "The nightly mobile behavior lane is red. Read the newest run and mobile-behavior-evidence artifact, then docs/engineering/testing.md and e2e/mobile-behavior.spec.ts. Reproduce with E2E_WORKERS=1 pnpm exec playwright test --config playwright.mobile.config.ts after pnpm e2e:build. Fix the regression or intended-flow mismatch without retries or timeout increases. Done is both mobile projects passing, workflow alert tests, lint, typecheck and repo checks passing. Close this issue in the fix PR.",
  },
  "simulate-day": {
    title: "Fix the nightly one-day simulation, which is red on main",
    kind: "risk",
    effort: "M",
    touches: [
      ".github/workflows/simulate-day.yml",
      "scripts/simulate-day/day.spec.ts",
      "e2e/paste-list.spec.ts",
      "e2e/sold-elsewhere.spec.ts",
    ],
    noticed:
      "The scheduled `Simulate a day` workflow failed on main. It drives one fresh shop through a whole dive day against the production build (book, sign, check in, roll call, underway, home, close out, recap) and stops at the first state the day cannot reach, then rehearses the one-trip trial (paste a list onto an unpriced trip, what went out, who is ready) with `e2e/paste-list.spec.ts` and `e2e/sold-elsewhere.spec.ts`. It is the only test of the whole day joining up, so while it is red nothing checks that the day still works end to end. Each red run after this one adds a comment with its link; the first green run closes this issue.",
    why: "It was found by the scheduled run, not by a change anyone was making. The cause is either a product regression in the state the run stopped at, or a copy or flow change the simulation was not updated for, and telling the two apart needs someone to read the run's transcript and screenshots.",
    proposed:
      "Read which step failed. For `Rehearse a trip run beside another booking tool`, the failed test and its assertion are in the step's log; reproduce with `pnpm e2e:run e2e/paste-list.spec.ts e2e/sold-elsewhere.spec.ts` after `pnpm e2e:build`. For `Drive the day`, download the failed run's `simulation` artifact and read `day.md`: it names every state reached and where the day stopped, with a screenshot of each. If the product is wrong, fix it with a regression test. If the product changed on purpose, update `scripts/simulate-day/day.spec.ts` to wait on the new role or heading. Do not widen a timeout or skip the state.",
    prompt:
      "The nightly one-day simulation (`.github/workflows/simulate-day.yml`, which runs `pnpm simulate:day --no-build` after `pnpm e2e:build`) is red on main. Read the newest failed run linked in this issue's body and comments. If the failed step is `Rehearse a trip run beside another booking tool`, read its log and reproduce with `pnpm e2e:run e2e/paste-list.spec.ts e2e/sold-elsewhere.spec.ts` after `pnpm e2e:build`; done is those two specs passing. Otherwise download its `simulation` artifact and read `day.md` and the last screenshot, then `simulation-test-results` for Playwright's trace. Read `scripts/simulate-day/day.spec.ts` and `docs/engineering/testing.md` first. Decide whether the stopped state is a product regression (fix it, starting with a failing regression test) or an intended change the spec missed (update the spec's wait to the new role or heading, never a longer timeout). Done is `pnpm e2e:build && pnpm simulate:day --no-build` completing locally, plus `pnpm lint`, `pnpm typecheck` and `pnpm check:repo`. Close this issue in the PR that lands the fix.",
  },
  "agency-canary": {
    title: "Fix the weekly agency canary: a public lookup no longer answers the extension",
    kind: "risk",
    effort: "S",
    touches: [
      ".github/workflows/agency-canary.yml",
      "scripts/agency-canary.ts",
      "scripts/agency-canary-forms.json",
      "extension/fill.js",
      "src/lib/certifications/agency-check/wording.ts",
    ],
    noticed:
      "The weekly `Agency canary` workflow failed on main. It loads the real extension in Chromium and checks one made-up diver at NAUI, SDI, GUE and CMAS, and it fails when an agency answers anything but no record, or when its form is not the recorded one. While it is red, a shop pressing Check with that agency may be told the page has changed or cannot be read. Each red week after this one adds a comment with its link; the first green week closes this issue.",
    why: "It was found by the scheduled run, not by a change anyone was making. The agency redesigned its form or reworded its answer, or its site was down; the run log names the agency, says which, and prints the forms as they are now.",
    proposed:
      "Read the failed step's log. If the form changed and the extension still fills it, record the new form in `scripts/agency-canary-forms.json`. If the extension could not fill it, fix `extension/fill.js` with a failing test first in `src/lib/certifications/cert-check-extension-fill.test.ts`. If the answer read as unreadable, add the page's wording to a fixture and to the judge. Never try to get past a page asking whether we are a person.",
    prompt:
      "The weekly agency canary (`.github/workflows/agency-canary.yml`, which runs `pnpm exec tsx scripts/agency-canary.ts`) is red on main. Read the newest failed run linked in this issue's body and comments: its log names the agency and prints the forms as they are now. Read `scripts/agency-canary.ts`, `extension/README.md` and the Weekly canary section of `docs/engineering/cert-check-extension-runbook.md` first. Fix the filler or the judge with a failing test first, or record the changed form in `scripts/agency-canary-forms.json` when the extension still fills it. Run only that agency with `--agency <name>`, once, and never try to get past a bot check. Done is that command printing no record and the same form, plus `pnpm lint`, `pnpm typecheck` and `pnpm check:repo`. Close this issue in the PR that lands the fix.",
  },
  "public-schedule-canary": {
    title: "Fix the public schedule canary: the site does not answer or draws no trip",
    kind: "risk",
    effort: "S",
    touches: [
      ".github/workflows/public-schedule-canary.yml",
      "scripts/public-schedule-canary.mjs",
      "docs/engineering/incident-response-runbook.md",
    ],
    noticed:
      "The three-hourly `Public schedule canary` workflow failed on main. It loads three marketing pages, which must answer 200 with a heading, and the demo shop's public schedule (the pilot shop's, once CANARY_SHOP_SLUG names it) in a browser and fails when the page links no departure, says \"No trips on the books yet\", or does not answer 200. While it is red a diver opening the shop's schedule may be looking at an empty shell and nothing else would have told us. Each red run after this one adds a comment with its link; the first green run closes this issue.",
    why: "It was found by the scheduled run, not by a change anyone was making. The cause is the deployment (down or serving an empty shell), the demo's clock-anchored board having aged out (the demo-refresh cron missed), or the schedule's markup changing so the canary no longer finds a departure link; the run log says which.",
    proposed:
      "Read the failed step's one-line reason. If the site is up and empty, run the demo refresh by hand as the incident runbook's table says and look at why it was missed. If the page draws trips and the canary does not see them, fix `drawnTripIds` with a failing test first. Do not loosen the check to make the run green.",
    prompt:
      "The three-hourly public schedule canary (`.github/workflows/public-schedule-canary.yml`, which runs `node scripts/public-schedule-canary.mjs`) is red on main. Read the newest failed run linked in this issue's body and comments and the reason it printed, then `scripts/public-schedule-canary.mjs`, its test, and the Uptime monitoring and demo-schedule rows of `docs/engineering/incident-response-runbook.md`. If the live page is empty, restore it as the runbook says and file why the demo refresh missed. If the page draws trips the canary does not link-match, fix the matcher with a failing test first. Done is a manual run of the workflow going green, plus `pnpm lint` and `pnpm check:repo`. Close this issue in the PR that lands the fix.",
  },
  "durations-refresh": {
    title: "Fix the weekly durations refresh, which is red on main",
    kind: "risk",
    effort: "S",
    touches: [
      ".github/workflows/durations-refresh.yml",
      "scripts/merge-test-durations.mjs",
      "scripts/e2e-durations.mjs",
    ],
    noticed:
      "The scheduled `Durations refresh` workflow failed. It folds the newest main CI run's measured durations into `scripts/test-durations.json` and `scripts/e2e-durations.json`, which the unit, Playwright and visual shards are dealt by. While it is red those files go stale and the shards drift apart, which shows up as one slow shard holding every pull request's CI. Each red run after this one adds a comment with its link; the first green run closes this issue.",
    why: "It was found by the scheduled run, not by a change anyone was making. The job reads other runs' artifacts and pushes to main, so it can fail for reasons outside this repository's code (an expired artifact, a refused push, a missing repository setting), and the run log is what says which.",
    proposed:
      "Read the failed run's log and find the failing step. If no main run carried all four unit-durations artifacts, find why the unit shards stopped uploading them in `.github/workflows/ci.yml`. If the push and the fallback pull request were both refused, name the repository setting in this issue for the owner. If a merge script threw, fix it with a test.",
    prompt:
      "The weekly durations refresh (`.github/workflows/durations-refresh.yml`) is red. Read the newest failed run linked in this issue's body and comments with `gh api repos/AaronBuxbaum/diveday/actions/runs/<id>/jobs` and its logs, and find the failing step. Read the workflow, `scripts/merge-test-durations.mjs` and `scripts/e2e-durations.mjs` first. A missing artifact is a `ci.yml` upload problem; a refused push needs the owner, so say which setting in a comment here; a script error is fixed with a failing test first. Done is a manual run of the workflow (its Run workflow button) going green, plus `pnpm lint`, `pnpm typecheck` and `pnpm check:repo` on the fix. Close this issue in the PR that lands the fix.",
  },
  mutation: {
    title: "Fix the weekly breakage drills, which are red on main",
    kind: "risk",
    effort: "M",
    touches: [
      ".github/workflows/mutation.yml",
      "scripts/mutation/run.mjs",
      "scripts/mutation/weekly-files.json",
    ],
    noticed:
      "The scheduled `Breakage drills` workflow failed on main. It breaks every line of each file in `scripts/mutation/weekly-files.json` one small way at a time (a flipped comparison, a skipped call, a dropped condition) and fails a file with a break no test caught, or whose unmutated tests are red. While it is red, a money or safety file has lines a broken version of which no test would notice. Each red run after this one adds a comment with its link; the first green run closes this issue.",
    why: "It was found by the scheduled run, not by a change anyone was making. It comes from a change that added logic without a test that pins it, or a test that stopped asserting; the per-file `mutation-file-*` artifact lists every surviving break by line.",
    proposed:
      "Download the red leg's `mutation-file-*` artifact and read its survivors. Add a test that fails for each break that matters. Rewrite a line whose break cannot change behavior so the break is impossible.",
    prompt:
      "The weekly breakage drills (`.github/workflows/mutation.yml`, which runs `pnpm mutate --file <path>` for each file in `scripts/mutation/weekly-files.json`) are red on main. Read the newest failed run linked in this issue's body and comments and download the red legs' `mutation-file-*` artifacts. Read `docs/engineering/testing.md` (Breakage drills) and `docs/architecture/decisions/20261122-diff-mutation-testing.md` first. For each surviving break, add a test that fails when that line is wrong, or rewrite a line whose break cannot alter behavior so the break is impossible; never weaken an assertion. Reproduce with `pnpm mutate --file <path>`. Done is that command passing for every red file, plus `pnpm lint`, `pnpm typecheck` and `pnpm check:repo`. Close this issue in the PR that lands the fix.",
  },
  "e2e-nightly": {
    title: "Fix the nightly quarantine and flake-hunt run, which is red on main",
    kind: "risk",
    effort: "S",
    touches: [".github/workflows/e2e-nightly.yml", "scripts/e2e-recent-failures.mjs"],
    noticed:
      "The scheduled `E2E nightly` workflow failed on main. It runs every `@quarantine` test and then each spec that failed on CI in the last 7 days five times. A red run means a quarantined test is still failing, a recent failure is a flake rather than a fixed break, or the run itself broke. Each red run after this one adds a comment with its link; the first green run closes this issue.",
    why: "It was found by the scheduled run, not by a change anyone was making. A quarantined test failing here is expected until its own issue is fixed; a spec from the flake hunt failing one of its five repeats is the evidence a quarantine needs, and nothing else in CI collects it.",
    proposed:
      'Read the failed run\'s log and its `e2e-nightly-report` artifact and name the failing tests. For a quarantined test, comment on its own quarantine issue. For a flake-hunt spec, fix the flake, or quarantine it with an issue and a 7-day expiry per `docs/engineering/testing.md` "Flakes". If the run itself broke (build, `scripts/e2e-recent-failures.mjs`), fix that with a test.',
    prompt:
      'The nightly quarantine and flake-hunt run (`.github/workflows/e2e-nightly.yml`) is red on main. Read the newest failed run linked in this issue\'s body and comments with `gh api repos/AaronBuxbaum/diveday/actions/runs/<id>/jobs` and its logs, and download its `e2e-nightly-report` artifact. Read `docs/engineering/testing.md` "Flakes" and `scripts/e2e-recent-failures.mjs` first. A failing quarantined test belongs to its own issue: comment there. A flake-hunt spec that failed one of its five repeats is a flake: fix it (starting from the trace, never a wider timeout) or quarantine it with an open issue and an expiry. A broken run is fixed with a failing test first. Done is a manual run of the workflow (its Run workflow button) going green, plus `pnpm lint`, `pnpm typecheck` and `pnpm check:repo`. Close this issue in the PR that lands the fix.',
  },
  "ci-health": {
    title: "Fix the weekly CI health check, which is red",
    kind: "risk",
    effort: "S",
    touches: [".github/workflows/ci-health.yml", "scripts/ci-health.mjs"],
    noticed:
      "The scheduled `CI health` workflow failed. A week over its thresholds never fails it (that opens its own issue), so a red run means the script could not read GitHub, threw, or refused to file a malformed issue body, and nobody is measuring red CI runs per pull request or the repeat-red rate until it is fixed. Each red run after this one adds a comment with its link; the first green run closes this issue.",
    why: "It was found by the scheduled run, not by a change anyone was making. The script reads the pull requests, workflow runs, jobs and check-run annotations endpoints, so a changed response shape, a token permission or an annotation format change can each break it, and only the run log says which.",
    proposed:
      "Read the failed step's log. Reproduce with `node scripts/ci-health.mjs --days 7` locally. If a response shape or annotation format changed, fix the reader with a failing test first in `scripts/ci-health.test.mjs`. Do not loosen a threshold to make the run green.",
    prompt:
      "The weekly CI health check (`.github/workflows/ci-health.yml`, which runs `node scripts/ci-health.mjs --file-issue`) is red. Read the newest failed run linked in this issue's body and comments, find the failing step, then read `scripts/ci-health.mjs`, `scripts/own-ci.mjs` and `scripts/ci-health.test.mjs`. Reproduce locally with `node scripts/ci-health.mjs --days 7`. Fix the cause with a failing test first. Done is a manual run of the workflow (its Run workflow button) going green, plus `pnpm lint`, `pnpm typecheck` and `pnpm check:repo`. Close this issue in the PR that lands the fix.",
  },
  "restore-drill": {
    title: "Fix the monthly restore drill, which is red on main",
    kind: "risk",
    effort: "S",
    touches: [
      ".github/workflows/restore-drill.yml",
      "scripts/restore-drill.mjs",
      "scripts/restore-drill-verify.ts",
      "docs/engineering/backup-and-restore-runbook.md",
    ],
    noticed:
      "The scheduled `Restore drill` workflow failed on main. It restores the newest full-cluster dump into a scratch Neon branch, signs in as the seeded owner, reads tomorrow's manifest and deletes the branch. While it is red nobody knows whether last week's dump can be restored, which is the only evidence a backup is a backup. Each red run after this one adds a comment with its link; the first green run closes this issue.",
    why: "It was found by the scheduled run, not by a change anyone was making. It can fail on configuration (an unset secret, an expired Neon key, a missing AWS role), on the dump itself (missing, small, or refused by pg_restore), or on the app reading a restored database; the run's step summary and log say which. If the log says a branch was NOT deleted, a copy of production is still sitting in Neon.",
    proposed:
      "Read the failed run's log and step summary. If a `restore-drill-*` branch was left behind, delete it in the Neon console first. A configuration failure needs the owner: name the secret or variable in a comment here. A pg_restore or sign-in failure is a real restore failure: treat it as an incident per the backup and restore runbook. Do not skip the sign-in or the manifest read to make the run green.",
    prompt:
      "The monthly restore drill (`.github/workflows/restore-drill.yml`, which runs `node scripts/restore-drill.mjs`) is red on main. Read the newest failed run linked in this issue's body and comments, its log and its step summary, then `docs/engineering/backup-and-restore-runbook.md` (the Monthly restore drill section), `scripts/restore-drill.mjs` and `scripts/restore-drill-verify.ts`. If the log says a branch was not deleted, ask the owner to delete it in the Neon console before anything else. Configuration failures need the owner; name the missing secret or variable in a comment. A failed pg_restore, sign-in or manifest read is a restore failure: reproduce it against a local Postgres restored from a dump the way the runbook says and fix it with a failing test first. Done is a manual run of the workflow going green, plus `pnpm lint`, `pnpm typecheck` and `pnpm check:repo`. Close this issue in the PR that lands the fix.",
  },
  "aws-deploy": {
    title: "Fix the AWS deploy of main, which failed",
    kind: "risk",
    effort: "S",
    touches: [
      ".github/workflows/aws-deploy.yml",
      "infra/lib/",
      "scripts/infra-held.mjs",
      "scripts/aws-app.mjs",
    ],
    noticed:
      "The `Deploy to AWS` workflow failed on a green main, so AWS still runs the last commit it did deploy. CloudFormation undoes a failed update by itself, and a version of the app that fails its check never gets visitors. Each failed run after this one adds a comment with its link; the first good one closes this issue.",
    why: "It was found by the deploy itself. The run can fail on its credentials, on the diff, on a resource AWS refused, on a migration, or on the check of the new version, and only the run's log says which.",
    proposed:
      "Read the failed step. A role that cannot be assumed is manual action `github-actions-cdk-oidc`. A resource AWS refused is fixed forward on main. Then run the workflow again with the green commit.",
    prompt:
      "The AWS deploy of main (`.github/workflows/aws-deploy.yml`) failed. Read the newest failed run linked in this issue, then `docs/engineering/infrastructure-runbook.md`, section 3. A missing role, variable or app setting (manual action `app-settings-on-aws`) is for the owner: name it in a comment here. A resource AWS refused is fixed on main, with a test in `infra/lib/` that fails first. Done is a run of the workflow that deploys a green commit, plus `pnpm lint`, `pnpm typecheck` and `pnpm check:repo` on any fix. Close this issue in the PR that lands the fix.",
  },
  "deploy-gate": {
    title: "Fix the production deploy gate, which failed to deploy a green commit",
    kind: "risk",
    effort: "S",
    touches: [
      ".github/workflows/deploy-gate.yml",
      "scripts/deploy-gate.mjs",
      "scripts/vercel-build.mjs",
    ],
    noticed:
      "The `Deploy gate` workflow failed. With the gate on, a push to main no longer builds production and this workflow is what deploys a green commit, so production is now behind main: the live site is the last commit it did deploy. Each failed run after this one adds a comment with its link; the first successful deploy closes this issue.",
    why: "It was found by the deploy itself, not by a change anyone was making. The run can fail on its own credentials, on the Vercel half of the switch being unset, or in the Vercel build (a refused migration, a failed `pnpm build`), and only the run log and the Vercel deployment log say which.",
    proposed:
      "Read the failed step. A missing secret or Vercel variable is manual action `production-deploy-gate`. A failed Vercel build is read in the deploy and migrations runbook, which says what a database migrated ahead of the live code means. Fix forward, then redeploy with the workflow's Run workflow button and the green sha.",
    prompt:
      "The production deploy gate (`.github/workflows/deploy-gate.yml`) failed. Read the newest failed run linked in this issue's body and comments, find the failing step, then read `scripts/deploy-gate.mjs` and the section on the deploy gate in `docs/engineering/deploy-and-migrations-runbook.md`. A configuration failure is for the owner: name the missing setting in a comment here. A build failure is fixed forward on main with a failing test first. Done is a run of the workflow deploying a green commit, plus `pnpm lint`, `pnpm typecheck` and `pnpm check:repo` on any fix. Close this issue in the PR that lands the fix.",
  },
};

/** The issue body for one workflow's alert; the run that opened it is named first. */
export function alertBody(alert, runUrl) {
  return renderFollowUpBody({
    kind: alert.kind,
    effort: alert.effort,
    touches: alert.touches,
    noticed: `${alert.noticed}\n\nFirst red run: ${runUrl}`,
    why: alert.why,
    proposed: alert.proposed,
    prompt: alert.prompt,
  });
}

/** What the guard would say about this alert's issue; empty means it may be filed. */
export function alertProblems(alert, runUrl) {
  return findIssueProblems({ number: 0, title: alert.title, body: alertBody(alert, runUrl) })
    .problems;
}

/**
 * Opens, comments on, or closes the workflow's alert issue. Returns what it did:
 * `opened`, `commented`, `closed` or `nothing`.
 */
export function reconcileAlert({ workflow, outcome, runUrl, tracker, dryRun = false, log }) {
  const alert = ALERTS[workflow];
  if (!alert) throw new Error(`workflow-alert: no alert for workflow "${workflow}"`);
  const open = tracker
    .listIssues({ label: ALERT_LABEL })
    .find((issue) => issue.title === alert.title);

  if (outcome === "success") {
    if (!open) return "nothing";
    tracker.comment(open.number, `Green again: ${runUrl}. Closing.`, { dryRun });
    tracker.closeIssue(open.number, { reason: "completed" }, { dryRun });
    log(`workflow-alert: closed #${open.number}.`);
    return "closed";
  }

  if (open) {
    tracker.comment(open.number, `Red again: ${runUrl}`, { dryRun });
    log(`workflow-alert: commented on #${open.number}.`);
    return "commented";
  }
  const problems = alertProblems(alert, runUrl);
  if (problems.length > 0) {
    throw new Error(
      `workflow-alert: the issue body fails check:follow-ups, so it was not filed:\n${problems.join("\n")}`,
    );
  }
  const created = tracker.createIssue(
    { title: alert.title, body: alertBody(alert, runUrl), labels: [TRIAGE_LABEL, ALERT_LABEL] },
    { dryRun },
  );
  log(`workflow-alert: opened ${created ? `#${created.number}` : "(dry run)"}.`);
  return "opened";
}

/**
 * `--workflow`, `--outcome success|failure`, `--run-url`, `--dry-run`.
 * @returns {{ dryRun: boolean, workflow: string, outcome: string, runUrl: string }}
 */
export function parseAlertArgs(argv) {
  /** @type {{ dryRun: boolean, workflow: string, outcome: string, runUrl: string }} */
  const args = { dryRun: false, workflow: "", outcome: "", runUrl: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--dry-run") args.dryRun = true;
    else if (flag === "--workflow") args.workflow = argv[++i];
    else if (flag === "--outcome") args.outcome = argv[++i];
    else if (flag === "--run-url") args.runUrl = argv[++i];
    else throw new Error(`workflow-alert: unknown argument ${flag}`);
  }
  if (!ALERTS[args.workflow]) {
    throw new Error(`workflow-alert: --workflow must be one of ${Object.keys(ALERTS).join(", ")}`);
  }
  if (args.outcome !== "success" && args.outcome !== "failure") {
    throw new Error("workflow-alert: --outcome must be success or failure");
  }
  if (!/^https:\/\/\S+$/.test(args.runUrl ?? "")) {
    throw new Error("workflow-alert: --run-url must be the run's https URL");
  }
  return args;
}

async function main() {
  const args = parseAlertArgs(process.argv.slice(2));
  reconcileAlert({ ...args, tracker: defaultTracker(), log: console.log });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
