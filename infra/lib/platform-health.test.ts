import * as cdk from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { expect, it } from "vitest";
import { InfraStack } from "./infra-stack";

it("reads CloudWatch and holds no grant on any bucket", () => {
  const stack = new InfraStack(new cdk.App(), "DiveDayPlatformHealth", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  const template = Template.fromStack(stack);
  const [userId] = Object.keys(
    template.findResources("AWS::IAM::User", {
      Properties: { UserName: "diveday-platform-health" },
    }),
  );
  const policies = Object.values(
    template.findResources("AWS::IAM::Policy", {
      Properties: { Users: Match.arrayWith([{ Ref: userId }]) },
    }),
  );
  expect(policies.map((policy) => policy.Properties.PolicyDocument.Statement)).toEqual([
    [
      {
        Action: ["cloudwatch:DescribeAlarms", "cloudwatch:GetMetricStatistics"],
        Effect: "Allow",
        Resource: "*",
      },
    ],
  ]);
});
