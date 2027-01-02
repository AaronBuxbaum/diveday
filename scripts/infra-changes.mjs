#!/usr/bin/env node
/** Asks AWS what a synthesized `cdk.out` would change, as JSON (ADR 20270102-deploy-to-aws-on-merge): `infra-changes.mjs <out.json> <folder for the templates>`. */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { readBounded, runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const NOTHING_TO_DO = /didn't contain changes|No updates are to be performed/;

/** @typedef {{ action: string, type: string, id: string, replacement: string }} Change */
/** @typedef {{ stack: string, changes: Change[] }} StackChanges */
/** @typedef {(args: string[]) => any} Aws */

/** @type {Aws} */
const aws = (args) => {
  const printed = readBounded("aws", [...args, "--output", "json"], {
    encoding: "utf8",
    timeoutMs: SUBPROCESS_TIMEOUTS.awsApi,
  });
  return printed.trim() ? JSON.parse(printed) : null;
};

/**
 * @param {string} directory
 * @param {string} account
 */
export function synthesizedStacks(directory, account) {
  const resolve = (/** @type {string} */ value) =>
    value.replaceAll("$" + "{AWS::Partition}", "aws").replaceAll("$" + "{AWS::AccountId}", account);
  const manifest = JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8"));
  return Object.entries(manifest.artifacts)
    .filter(([, artifact]) => artifact.type === "aws:cloudformation:stack")
    .map(([id, { environment, properties }]) => ({
      id,
      name: properties.stackName,
      region: environment.split("/").at(-1),
      template: path.join(directory, properties.templateFile),
      bucket: new URL(resolve(properties.stackTemplateAssetObjectUrl)).host,
      executionRole: resolve(properties.cloudFormationExecutionRoleArn),
    }));
}

/**
 * @param {{ ResourceChange?: Record<string, string> }[]} changes
 * @returns {Change[]}
 */
export function readChanges(changes) {
  return changes
    .flatMap(({ ResourceChange }) => (ResourceChange ? [ResourceChange] : []))
    .filter(({ ResourceType }) => ResourceType !== "AWS::CDK::Metadata")
    .map(({ Action, ResourceType, LogicalResourceId, Replacement }) => ({
      action: Action,
      type: ResourceType,
      id: LogicalResourceId,
      replacement: Replacement ?? "False",
    }));
}

/**
 * @param {ReturnType<typeof synthesizedStacks>[number]} stack
 * @param {string} folder
 * @param {Aws} call
 * @returns {Change[]}
 */
export function changesTo(stack, folder, call = aws, wait = waitForChangeSet) {
  const body = readFileSync(stack.template, "utf8");
  const template = JSON.parse(body);
  const at = ["--region", stack.region];
  const deployed = deployedStack(stack.name, at, call);
  if (!deployed) {
    return Object.entries(template.Resources).map(([id, { Type }]) => ({
      action: "Add",
      type: Type,
      id,
      replacement: "False",
    }));
  }
  const key = `${folder}/${createHash("sha256").update(body).digest("hex")}.json`;
  call([
    "s3api",
    "put-object",
    "--bucket",
    stack.bucket,
    "--key",
    key,
    "--body",
    stack.template,
    ...at,
  ]);
  const kept = (deployed.Parameters ?? [])
    .map((/** @type {{ ParameterKey: string }} */ { ParameterKey }) => ParameterKey)
    .filter((/** @type {string} */ name) => name in (template.Parameters ?? {}))
    .map((/** @type {string} */ name) => `ParameterKey=${name},UsePreviousValue=true`);
  const { Id } = call([
    "cloudformation",
    "create-change-set",
    "--stack-name",
    stack.name,
    "--change-set-name",
    `compare-${randomUUID()}`,
    "--template-url",
    `https://${stack.bucket}.s3.${stack.region}.amazonaws.com/${key}`,
    "--role-arn",
    stack.executionRole,
    "--capabilities",
    "CAPABILITY_NAMED_IAM",
    "CAPABILITY_AUTO_EXPAND",
    ...(kept.length > 0 ? ["--parameters", ...kept] : []),
    ...at,
  ]);
  wait(Id, at);
  const set = call(["cloudformation", "describe-change-set", "--change-set-name", Id, ...at]);
  call(["cloudformation", "delete-change-set", "--change-set-name", Id, ...at]);
  if (set.Status === "CREATE_COMPLETE") return readChanges(set.Changes);
  if (set.Status === "FAILED" && NOTHING_TO_DO.test(set.StatusReason ?? "")) return [];
  throw new Error(`infra-changes: ${stack.id}: ${set.Status}: ${set.StatusReason ?? "no reason"}`);
}

/**
 * @param {string} name
 * @param {string[]} at
 * @param {Aws} call
 */
function deployedStack(name, at, call) {
  try {
    return call(["cloudformation", "describe-stacks", "--stack-name", name, ...at]).Stacks[0];
  } catch (error) {
    const { message = "", stderr = "" } = /** @type {{ message?: string, stderr?: string }} */ (
      error
    );
    if (`${message}${stderr}`.includes("does not exist")) return null;
    throw error;
  }
}

/**
 * @param {string} id
 * @param {string[]} at
 */
function waitForChangeSet(id, at) {
  runBounded(
    "aws",
    ["cloudformation", "wait", "change-set-create-complete", "--change-set-name", id, ...at],
    { stdio: "ignore", timeoutMs: SUBPROCESS_TIMEOUTS.cdkSynth },
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [output, folder] = process.argv.slice(2);
  const { Account } = aws(["sts", "get-caller-identity"]);
  /** @type {StackChanges[]} */
  const found = synthesizedStacks("cdk.out", Account).map((stack) => ({
    stack: stack.id,
    changes: changesTo(stack, folder),
  }));
  if (found.length === 0) throw new Error("infra-changes: cdk.out holds no stack");
  writeFileSync(output, JSON.stringify(found, null, 2));
  for (const { stack, changes } of found) console.log(`${stack}: ${changes.length} change(s)`);
}
