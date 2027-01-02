#!/usr/bin/env node
/** Lists the changes a person must deploy (ADR 20270102-deploy-to-aws-on-merge), from `infra-changes.mjs`. `--unattended` is a deploy nobody watches. */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPLACEABLE = new Set(["AWS::Budgets::Budget", "AWS::SNS::Subscription"]);

/**
 * @param {import("./infra-changes.mjs").StackChanges[]} found
 * @param {{ unattended?: boolean }} [options]
 */
export function heldChanges(found, { unattended = false } = {}) {
  return found.flatMap(({ stack, changes }) =>
    changes.flatMap(({ action, type, id, replacement }) => {
      const line = (/** @type {string} */ what) => [`${what}: ${type} ${stack}/${id}`];
      if (action !== "Add" && action !== "Modify") return line(action);
      if (action === "Modify" && replacement !== "False" && !REPLACEABLE.has(type)) {
        return line(replacement === "True" ? "Replace" : "May replace");
      }
      return unattended && id.startsWith("CredentialsEnvDocument") ? line("Credentials") : [];
    }),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input, output, ...flags] = process.argv.slice(2);
  const found = JSON.parse(readFileSync(input, "utf8"));
  const held = heldChanges(found, { unattended: flags.includes("--unattended") });
  writeFileSync(output, held.join("\n"));
  for (const line of held) console.log(line);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `found=${held.length > 0}\n`);
  }
}
