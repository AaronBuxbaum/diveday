#!/usr/bin/env node
/** Lists the `cdk diff` changes a person must deploy (ADR 20270102-deploy-to-aws-on-merge). `--unattended` is a deploy nobody watches. */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const EXEMPT = new Set(["AWS::Budgets::Budget"]);
const REPLACEABLE = new Set(["AWS::SNS::Subscription"]);
const CHANGE = /^\[[-+~]\] (AWS::\S+) (.*)$/;
const LOSS = /\b(destroy|orphan|replace|may be replaced)$/;

/** @param {string} diffText @param {{ unattended?: boolean }} [options] */
export function heldChanges(diffText, { unattended = false } = {}) {
  return diffText
    .replace(ANSI, "")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => {
      const [, type, rest] = line.match(CHANGE) ?? [];
      if (!type) return false;
      if (unattended && / CredentialsEnvDocument\w*$/.test(rest)) return true;
      const loss = rest.match(LOSS)?.[1];
      if (!loss || EXEMPT.has(type)) return false;
      return !(REPLACEABLE.has(type) && loss.includes("replace"));
    });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input, output, ...flags] = process.argv.slice(2);
  const held = heldChanges(readFileSync(input, "utf8"), {
    unattended: flags.includes("--unattended"),
  });
  writeFileSync(output, held.join("\n"));
  for (const line of held) console.log(line);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `found=${held.length > 0}\n`);
  }
}
