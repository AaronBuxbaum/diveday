import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { EmailStack } from "./email-stack";
import { SES_REGION } from "./stack-config";
import { resourcesOf } from "./template.test-support";

/**
 * The email stack, not the main one: SES's resources live in their own region
 * and their own stack since 2026-09-03 (ADR
 * 20260910-one-region-in-us-east-2). Pinned to `SES_REGION` rather than to
 * a literal so that the day the constant moves back, this suite follows it
 * instead of failing on a region nobody deploys into any more.
 */
function template() {
  const app = new cdk.App();
  const stack = new EmailStack(app, "DiveDaySesCompliance", {
    env: { account: "123456789012", region: SES_REGION },
  });
  return Template.fromStack(stack);
}

describe("SES recipient protection", () => {
  it("adds hard bounces and complaints to SES account suppression", () => {
    const configurationSets = resourcesOf(
      template(),
      "AWS::SES::ConfigurationSet",
      z
        .looseObject({
          SuppressionOptions: z
            .looseObject({ SuppressedReasons: z.array(z.string()).optional() })
            .optional(),
        })
        .optional(),
    );
    const configurationSet = Object.values(configurationSets)[0];

    expect(configurationSet?.Properties?.SuppressionOptions?.SuppressedReasons).toEqual([
      "BOUNCE",
      "COMPLAINT",
    ]);
  });

  it("publishes the configuration set's own reputation metrics", () => {
    const configurationSets = resourcesOf(
      template(),
      "AWS::SES::ConfigurationSet",
      z
        .looseObject({
          ReputationOptions: z
            .looseObject({ ReputationMetricsEnabled: z.boolean().optional() })
            .optional(),
        })
        .optional(),
    );
    const configurationSet = Object.values(configurationSets)[0];
    expect(configurationSet?.Properties?.ReputationOptions?.ReputationMetricsEnabled).toBe(true);
  });

  /**
   * Every bounce and complaint reaches the app through the SNS event
   * destination; the identity must not also forward each one as an email to
   * notifications@ses.dive.day, a mailbox nobody reads. The event destination is the
   * other half of that claim, so it is pinned here too.
   */
  it("takes bounce and complaint feedback through SNS, never forwarded as mail to the sender", () => {
    const built = template();
    const identities = resourcesOf(
      built,
      "AWS::SES::EmailIdentity",
      z
        .looseObject({
          FeedbackAttributes: z
            .looseObject({ EmailForwardingEnabled: z.boolean().optional() })
            .optional(),
        })
        .optional(),
    );
    const identity = Object.values(identities)[0];
    expect(identity?.Properties?.FeedbackAttributes?.EmailForwardingEnabled).toBe(false);

    const destinations = resourcesOf(
      built,
      "AWS::SES::ConfigurationSetEventDestination",
      z
        .looseObject({
          EventDestination: z
            .looseObject({ MatchingEventTypes: z.array(z.string()).optional() })
            .optional(),
        })
        .optional(),
    );
    const events = Object.values(destinations).flatMap(
      (destination) => destination.Properties?.EventDestination?.MatchingEventTypes ?? [],
    );
    // CloudFormation spells the event types in lower case.
    expect(events).toEqual(expect.arrayContaining(["bounce", "complaint"]));
  });
});
