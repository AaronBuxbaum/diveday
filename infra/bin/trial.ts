#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import * as cdk from "aws-cdk-lib";
import { z } from "zod";
import { PRIMARY_REGION } from "../lib/stack-config";
import { WebStack } from "../lib/web-stack";

const build = path.resolve(process.env.OPEN_NEXT_DIR ?? ".open-next");
const { behaviors } = z
  .object({ behaviors: z.array(z.object({ pattern: z.string(), origin: z.string().optional() })) })
  .parse(JSON.parse(readFileSync(path.join(build, "open-next.output.json"), "utf8")));

const app = new cdk.App();
new WebStack(app, "DiveDayTrial", {
  stackName: "diveday-trial",
  env: { region: PRIMARY_REGION },
  tags: { Project: "diveday", ManagedBy: "cdk", Trial: "aws-hosting" },
  build,
  files: behaviors.filter(({ origin }) => origin === "s3").map(({ pattern }) => pattern),
});
