import * as iam from "aws-cdk-lib/aws-iam";
import type { InfraStack } from "../infra-stack";
import type { readPreamble } from "./preamble";

/**
 * The read-only identity behind the platform health page (ADR 20261223-platform-health-page). It
 * reads CloudWatch and nothing else. The date of the newest database dump reaches it as a metric the
 * freshness check logs (S19), because no key that lives in Vercel may hold a grant on that bucket.
 */
export function addPlatformHealth(this: InfraStack, ctx: ReturnType<typeof readPreamble>) {
  const { envValues, mintAccessKey } = ctx;
  const user = new iam.User(this, "PlatformHealthUser", { userName: "diveday-platform-health" });
  user.addToPrincipalPolicy(
    new iam.PolicyStatement({
      actions: ["cloudwatch:DescribeAlarms", "cloudwatch:GetMetricStatistics"],
      resources: ["*"],
    }),
  );
  const key = mintAccessKey("PlatformHealthUserAccessKey", user);
  envValues.HEALTH_AWS_ACCESS_KEY_ID = key.id;
  envValues.HEALTH_AWS_SECRET_ACCESS_KEY = key.secret;
}
