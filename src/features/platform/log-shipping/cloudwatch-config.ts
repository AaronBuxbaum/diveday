import { deployEnvironment } from "@/lib/platform/deployment";
import { type Environment, liveEnvironment } from "@/lib/platform/env";
/** Absent is a first-class state: with no credentials `log()` writes to the console only and nothing warns (ADR 20260806-cloudwatch-log-shipping). */
export type CloudWatchLogsConfig = {
  readonly region: string;
  /** Created by the CDK stack; the shipper may not create groups. */
  readonly logGroupName: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** In the stream name, so a preview's lines never sit unlabelled beside production's. */
  readonly environment: string;
};

/** Not zod: `log()` is reachable from client components via `src/i18n/on-error.ts`, and a schema here pulled a 375 KB zod chunk into the browser bundle. */
function required(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** All four credentials or nothing: half-configured reads as unset. `DIVEDAY_DISABLE_EXTERNAL_HTTP=1` short-circuits first, so an e2e run never reaches AWS. */
export function readCloudWatchLogsConfig(
  env: Environment = liveEnvironment(),
): CloudWatchLogsConfig | null {
  if (env.DIVEDAY_DISABLE_EXTERNAL_HTTP === "1") return null;
  const region = required(env.CLOUDWATCH_AWS_REGION);
  const logGroupName = required(env.CLOUDWATCH_LOG_GROUP);
  const accessKeyId = required(env.CLOUDWATCH_AWS_ACCESS_KEY_ID);
  const secretAccessKey = required(env.CLOUDWATCH_AWS_SECRET_ACCESS_KEY);
  const environment = required(deployEnvironment(env) || env.NODE_ENV || "development");
  if (!region || !logGroupName || !accessKeyId || !secretAccessKey || !environment) return null;
  return { region, logGroupName, accessKeyId, secretAccessKey, environment };
}
