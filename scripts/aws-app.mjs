#!/usr/bin/env node
/**
 * Releases the app on AWS (ADR 20270102-app-goes-live-after-a-check), one step per call:
 * `settings <file>`, `run <file> <command…>`, `check <host> <sha>`, `promote <revision> <sha>`, `undo`.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { readBounded, runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const STACK = "diveday-web";
const REGION = "us-east-1";
const EMPTY_BODY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** @param {string[]} args @param {number} [timeoutMs] */
const aws = (args, timeoutMs = SUBPROCESS_TIMEOUTS.awsApi) => {
  const printed = readBounded("aws", [...args, "--region", REGION, "--output", "json"], {
    encoding: "utf8",
    timeoutMs,
  });
  return printed.trim() ? JSON.parse(printed) : null;
};

/** @param {string} value */
const maskable = (value) => value.split("\n").filter((line) => line.trim().length >= 8);

/** @param {string} file */
function settings(file) {
  const { SecretString, VersionId } = aws([
    "secretsmanager",
    "get-secret-value",
    "--secret-id",
    "diveday/app-settings",
  ]);
  /** @type {Record<string, string>} */
  const values = JSON.parse(SecretString);
  for (const line of Object.values(values).flatMap(maskable)) console.log(`::add-mask::${line}`);
  writeFileSync(file, SecretString, { mode: 0o600 });
  appendFileSync(process.env.GITHUB_OUTPUT ?? "/dev/stdout", `version=${VersionId}\n`);
}

/** @param {string} file @param {string[]} command */
function run(file, [command, ...args]) {
  const result = runBounded(command, args, {
    stdio: "inherit",
    env: { ...JSON.parse(readFileSync(file, "utf8")), ...process.env },
    timeoutMs: SUBPROCESS_TIMEOUTS.build,
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

/** What a release must answer before a visitor is sent to it. @param {string} sha */
export const checksFor = (sha) => [
  { page: "/api/health", wants: `"commit":"${sha.slice(0, 7)}"` },
  { page: "/", wants: "</html>" },
  { page: "/status", wants: 'data-platform-status="ok"' },
];

/** The new revision answers only signed requests, so curl signs them. The keys go in on stdin. @param {string} url */
function signedGet(url) {
  const {
    AWS_ACCESS_KEY_ID: id,
    AWS_SECRET_ACCESS_KEY: key,
    AWS_SESSION_TOKEN: token,
  } = process.env;
  const config = [
    `url = "${url}"`,
    `aws-sigv4 = "aws:amz:${REGION}:lambda"`,
    `user = "${id}:${key}"`,
    `header = "x-amz-security-token: ${token}"`,
    `header = "x-amz-content-sha256: ${EMPTY_BODY}"`,
    "max-time = 60",
  ];
  return readBounded("curl", ["--silent", "--show-error", "--fail", "--config", "-"], {
    input: config.join("\n"),
    encoding: "utf8",
    timeoutMs: SUBPROCESS_TIMEOUTS.awsApi + 30_000,
  });
}

/** @param {string} host @param {string} sha @param {{ get?: (url: string) => string, pauseMs?: number }} [options] */
export async function check(host, sha, { get = signedGet, pauseMs = 10_000 } = {}) {
  for (const { page, wants } of checksFor(sha)) {
    for (let attempt = 1; ; attempt += 1) {
      let answer = "";
      try {
        answer = get(`https://${host}${page}`);
      } catch (error) {
        answer = error instanceof Error ? error.message : "no answer";
      }
      if (answer.includes(wants)) break;
      if (attempt === 6)
        throw new Error(`${page} did not answer with ${wants}. Visitors stay where they were.`);
      await wait(pauseMs);
    }
    console.log(`${page} answers as it should.`);
  }
}

/** @typedef {{ revision: string, commit: string }} Release */

/**
 * The stack's parameters with visitors on `next`, or on the one before when `next` is null. Null: already there.
 * An undo leaves nothing to go back to, so pressing it twice cannot return to the version it left.
 * @param {{ ParameterKey: string, ParameterValue: string }[]} parameters @param {Release | null} next
 */
export function moveTo(parameters, next) {
  const value = (/** @type {string} */ key) =>
    parameters.find(({ ParameterKey }) => ParameterKey === key)?.ParameterValue ?? "";
  const target = next ?? { revision: value("PreviousRevision"), commit: value("PreviousCommit") };
  if (!target.revision) throw new Error("There is no earlier revision to go back to.");
  if (target.revision === value("LiveRevision")) return null;
  /** @type {Record<string, string>} */
  const moved = {
    LiveRevision: target.revision,
    LiveCommit: target.commit,
    PreviousRevision: next ? value("LiveRevision") : "",
    PreviousCommit: next ? value("LiveCommit") : "",
  };
  return parameters.map(({ ParameterKey }) =>
    ParameterKey in moved
      ? { ParameterKey, ParameterValue: moved[ParameterKey] }
      : { ParameterKey, UsePreviousValue: true },
  );
}

/** @param {Release | null} next */
function promote(next) {
  const { Parameters } = aws(["cloudformation", "describe-stacks", "--stack-name", STACK])
    .Stacks[0];
  const parameters = moveTo(Parameters, next);
  if (!parameters) return console.log("Visitors are already on that revision.");
  aws([
    ...["cloudformation", "update-stack", "--stack-name", STACK, "--use-previous-template"],
    ...["--capabilities", "CAPABILITY_IAM", "CAPABILITY_NAMED_IAM"],
    ...["--parameters", JSON.stringify(parameters)],
  ]);
  aws(
    ["cloudformation", "wait", "stack-update-complete", "--stack-name", STACK],
    SUBPROCESS_TIMEOUTS.wizardStep,
  );
  console.log("Visitors are on the new revision.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [step, ...rest] = process.argv.slice(2);
  if (step === "settings") settings(rest[0]);
  else if (step === "run") run(rest[0], rest.slice(1));
  else if (step === "check") await check(rest[0], rest[1]);
  else if (step === "promote") promote({ revision: rest[0], commit: rest[1] });
  else if (step === "undo") promote(null);
  else throw new Error(`aws-app: unknown step ${step}`);
}
