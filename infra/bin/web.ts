#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import * as cdk from "aws-cdk-lib";
import { z } from "zod";
import { WEB_STACK_NAME } from "../lib/stack/shared";
import { PRIMARY_REGION } from "../lib/stack-config";
import { WebStack } from "../lib/web-stack";

const build = path.resolve(process.env.OPEN_NEXT_DIR ?? ".open-next");
const { behaviors } = z
  .object({ behaviors: z.array(z.object({ pattern: z.string(), origin: z.string().optional() })) })
  .parse(JSON.parse(readFileSync(path.join(build, "open-next.output.json"), "utf8")));

const common = {
  env: { region: PRIMARY_REGION },
  build,
  files: behaviors.filter(({ origin }) => origin === "s3").map(({ pattern }) => pattern),
};

const app = new cdk.App();
const commit = process.env.DEPLOY_COMMIT;
if (commit) {
  new WebStack(app, "DiveDayWeb", {
    ...common,
    stackName: WEB_STACK_NAME,
    tags: { Project: "diveday", ManagedBy: "cdk" },
    commit: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .parse(commit),
  });
} else {
  new WebStack(app, "DiveDayTrial", {
    ...common,
    stackName: "diveday-trial",
    tags: { Project: "diveday", ManagedBy: "cdk", Trial: "aws-hosting" },
  });
}
