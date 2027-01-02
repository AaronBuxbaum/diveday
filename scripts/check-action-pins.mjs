import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { ciFiles, isWorkflow } from "./workflow-files.mjs";

/**
 * Every workflow pins what it runs: each Action to a commit with its version beside it, and each
 * job to one named runner image (ADR 20260730-linux-ci-runners).
 *
 * **Actions.** A tag is a pointer its owner can move; a full commit SHA cannot. The `# vX.Y.Z`
 * comment is what a reader and Dependabot read to know what the SHA is. A local action
 * (`./.github/actions/...`) is this repository's own code and is exempt; a Docker reference must
 * be pinned by digest. The reg-suit publisher is called `@main` because its OIDC role trusts only
 * that `job_workflow_ref`, and a pull request cannot move protected `main`.
 *
 * **Runner image.** `ubuntu-latest` is a moving label, and every visual baseline is rendered on
 * one image: a different FreeType, font set or system Chromium is a pixel diff no code caused.
 * Every `runs-on:` in `.github/workflows/` says `RUNNER_IMAGE`, or reads the answer of
 * `scripts/ci-runner-pick.mjs` with `RUNNER_IMAGE` as its fallback (`RUNNER_PICK`); the iOS
 * shell's workflow alone runs on `MAC_RUNNER_IMAGE`. The Playwright browser cache key names the
 * image (`ImageOS`), not just `runner.os`, so a browser downloaded on one image is never restored
 * onto the next. Moving images is one pull request that changes `RUNNER_IMAGE` and rebaselines
 * on purpose.
 *
 * @guard action-pins
 * @rule scripts
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The one runner image every job runs on. */
export const RUNNER_IMAGE = "ubuntu-24.04";

/**
 * The iOS shell builds only on macOS (ADR 20260804-ios-native-shell). Its one
 * workflow runs on a named macOS image, held to the same rule: no moving label.
 */
export const MAC_RUNNER_IMAGE = "macos-26";
export const MAC_WORKFLOW = ".github/workflows/deck-ios.yml";

export const ARM_RUNNER_IMAGE = `${RUNNER_IMAGE}-arm`;
export const ARM_WORKFLOWS = [
  ".github/workflows/aws-trial.yml",
  ".github/workflows/aws-deploy.yml",
];

/** The one dynamic `runs-on:` allowed: the runner pick, falling back to the image. */
export const RUNNER_PICK = `\${{ fromJSON(needs.changes.outputs.runner || '"${RUNNER_IMAGE}"') }}`;

export const PLAYWRIGHT_CACHE_ACTION = ".github/actions/playwright-shell/action.yml";

/** Each `runs-on:` that is not the pinned image, as `file:line runs on label`. */
export function findRunnerDrift(workflows) {
  const drift = [];
  for (const [file, text] of workflows) {
    text.split("\n").forEach((line, index) => {
      const match = line.match(/^\s*runs-on:\s*(.+?)\s*(?:#.*)?$/);
      if (!match) return;
      const label = match[1].replace(/^["']|["']$/g, "");
      if (file === MAC_WORKFLOW && label === MAC_RUNNER_IMAGE) return;
      if (ARM_WORKFLOWS.includes(file) && label === ARM_RUNNER_IMAGE) return;
      if (label !== RUNNER_IMAGE && match[1] !== RUNNER_PICK) {
        drift.push(
          `${file}:${index + 1} runs on \`${label}\`; every job runs on \`${RUNNER_IMAGE}\`.`,
        );
      }
    });
  }
  return drift;
}

/** The cache key of the Playwright action must name the runner image. */
export function findCacheKeyDrift(actionText) {
  if (actionText === undefined) {
    return [`${PLAYWRIGHT_CACHE_ACTION} is missing; this guard cannot check its cache key.`];
  }
  const key = actionText.match(/^\s*key:\s*(.+)$/m)?.[1];
  if (key === undefined) return [`${PLAYWRIGHT_CACHE_ACTION} has no cache \`key:\`.`];
  if (!key.includes("steps.image.outputs.os") || !actionText.includes("${ImageOS")) {
    return [
      `${PLAYWRIGHT_CACHE_ACTION}'s cache key is \`${key}\`. It must name the runner image (\`ImageOS\`, through the \`image\` step), or a browser downloaded on one image is restored onto the next.`,
    ];
  }
  return [];
}

const USES = /^\s*-?\s*uses:\s*(?<ref>[^\s#]+)\s*(?:#\s*(?<comment>.*))?$/u;
const PINNED = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/u;
const DOCKER_PINNED = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/u;
const VERSION_COMMENT = /^v\d+\.\d+\.\d+\b/u;
const REG_SUIT_PUBLISHER_ON_MAIN =
  "AaronBuxbaum/diveday/.github/workflows/reg-suit-publish.yml@main";

/**
 * The unpinned `uses:` lines in one file's text, as `file:line: why`.
 *
 * @param {string} file
 * @param {string} text
 * @returns {string[]}
 */
export function findUnpinnedActions(file, text) {
  const problems = [];
  for (const [index, line] of text.split("\n").entries()) {
    const match = USES.exec(line);
    if (!match?.groups) continue;
    const { ref, comment } = match.groups;
    const where = `${file}:${index + 1}`;
    if (ref.startsWith("./") || ref === REG_SUIT_PUBLISHER_ON_MAIN) continue;
    if (ref.startsWith("docker://")) {
      if (!DOCKER_PINNED.test(ref)) problems.push(`${where}: ${ref} is not pinned by digest`);
      continue;
    }
    if (!PINNED.test(ref)) {
      problems.push(`${where}: ${ref} is not pinned to a 40-character commit SHA`);
      continue;
    }
    if (!comment || !VERSION_COMMENT.test(comment.trim())) {
      problems.push(`${where}: ${ref} has no version comment`);
    }
  }
  return problems;
}

// Imported by the tests, which must not read the tree or exit the process.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = await ciFiles(ROOT);
  const workflows = files.filter(([file]) => isWorkflow([file]));
  const action = files.find(([file]) => file === PLAYWRIGHT_CACHE_ACTION)?.[1];
  const unpinned = files.flatMap(([file, text]) => findUnpinnedActions(file, text));
  const drift = [...findRunnerDrift(workflows), ...findCacheKeyDrift(action)];
  if (unpinned.length > 0) {
    console.error("action-pins: a workflow runs an Action by a tag its owner can move:");
    console.error(unpinned.map((line) => `- ${line}`).join("\n"));
    console.error(
      "\nPin it to the commit the tag points at, with the version as a comment: `uses: owner/repo@<40-hex sha> # v1.2.3`. Only `AaronBuxbaum/diveday/.github/workflows/reg-suit-publish.yml@main` is exempt (its OIDC role trusts that ref alone). `git ls-remote --tags https://github.com/owner/repo` lists tags.",
    );
  }
  if (drift.length > 0) {
    console.error("CI is not pinned to one runner image:");
    console.error(drift.map((p) => `- ${p}`).join("\n"));
    console.error(
      `\nA moving label renders the visual baselines on whichever image GitHub hands out. Pin \`runs-on: ${RUNNER_IMAGE}\`; to move images, change RUNNER_IMAGE in scripts/check-action-pins.mjs in one pull request that rebaselines on purpose.`,
    );
  }
  if (unpinned.length > 0 || drift.length > 0) process.exit(1);
  console.log(
    `action-pins: ${files.length} workflow files; every third-party Action is pinned to a commit, ${workflows.length} workflows run on ${RUNNER_IMAGE}, and the Playwright cache key names the image`,
  );
}
