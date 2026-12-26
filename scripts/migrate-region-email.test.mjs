// The email stack's own move: the active rule set, the inbound bucket, and SES catching up.

import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { EMAIL_STACK_NAME, SES_REGION } from "../config/aws-regions.mjs";
import {
  awsLog,
  directories,
  fixture,
  OLD_REGION,
  pnpmLog,
  run,
  teardown,
} from "./migrate-region.fixtures.mjs";

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

describe("infra:migrate-region moving the email stack", () => {
  it("deactivates the old region's rule set, then deletes the old email stack", () => {
    const directory = fixture({
      stacks: { [`${EMAIL_STACK_NAME}@${OLD_REGION}`]: "UPDATE_COMPLETE" },
      activeRuleSet: "diveday-inbound",
    });

    // Its presence alone is enough to need the confirmation.
    const unconfirmed = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
    );
    expect(unconfirmed.status).toBe(1);
    expect(unconfirmed.stderr).toContain("Refusing to delete anything non-interactively");
    expect(awsLog(directory)).not.toContain("delete-stack");

    const result = run(directory, ...teardown);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`stack ${EMAIL_STACK_NAME} in ${OLD_REGION}: present`);
    const log = awsLog(directory).split("\n");
    const deactivate = log.findIndex((line) => line.includes("ses set-active-receipt-rule-set"));
    const deleteStack = log.findIndex((line) =>
      line.includes(`delete-stack --stack-name ${EMAIL_STACK_NAME} --region ${OLD_REGION}`),
    );
    expect(deactivate).toBeGreaterThanOrEqual(0);
    expect(deleteStack).toBeGreaterThan(deactivate);
    // No name: that is what deactivates. With one it would activate.
    expect(log[deactivate]).toContain(`--region ${OLD_REGION}`);
    expect(log[deactivate]).not.toContain("--rule-set-name");
  });

  it("leaves another active rule set on and still deletes the old email stack", () => {
    const directory = fixture({
      stacks: { [`${EMAIL_STACK_NAME}@${OLD_REGION}`]: "UPDATE_COMPLETE" },
      activeRuleSet: "somebody-elses-rules",
    });
    const result = run(directory, ...teardown);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("is somebody-elses-rules, not ours");
    const log = awsLog(directory);
    expect(log).not.toContain("ses set-active-receipt-rule-set");
    expect(log).toContain(`delete-stack --stack-name ${EMAIL_STACK_NAME} --region ${OLD_REGION}`);
  });

  it("retries the email stack's create while SES still sees its bucket in the old region", () => {
    // The 2026-09-26 step-4 failure, word for word.
    const directory = fixture({
      emailDeployFailures: 2,
      stackEventReasons: [
        "Could not publish to bucket diveday-inbound-mail. Your bucket must be in the same region as your Amazon SES configuration.",
      ],
    });
    const result = run(directory, ...teardown, "--from-step", "4");

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("SES still places the inbound mail bucket");
    const commands = pnpmLog(directory).trim().split("\n");
    expect(commands.filter((line) => line.startsWith("infra:deploy DiveDayEmail "))).toHaveLength(
      3,
    );
    // And the whole-estate deploy the existing step 4 always ended on.
    expect(commands.at(-1)).toBe("infra:deploy --require-approval never");
  });

  it("retries the email stack's create on a bucket name S3 has not freed", () => {
    const directory = fixture({
      emailDeployFailures: 1,
      stackEventReasons: [
        "A conflicting conditional operation is currently in progress against this resource. Please try again.",
      ],
    });
    const result = run(directory, ...teardown, "--from-step", "4");

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("S3 has not freed the bucket names yet");
    expect(pnpmLog(directory).match(/infra:deploy DiveDayEmail /g)).toHaveLength(2);
  });

  it("gives up on an email-stack failure that is not AWS catching up", () => {
    const directory = fixture({
      emailDeployFailures: 1,
      stackEventReasons: ["Resource handler returned message: not authorized"],
    });
    const result = run(directory, ...teardown, "--from-step", "4");

    expect(result.status).toBe(1);
    expect(pnpmLog(directory).match(/infra:deploy DiveDayEmail /g)).toHaveLength(1);
    expect(pnpmLog(directory)).not.toContain("infra:deploy --require-approval never");
  });

  it("sweeps a rolled-back email stack and the inbound bucket it retained", () => {
    // What the operator did by hand on 2026-09-26: delete the
    // ROLLBACK_COMPLETE stack, then the RETAIN bucket its rollback kept, whose
    // get-bucket-location answered null -- us-east-1.
    const directory = fixture({
      resourcesExist: true,
      bucketRegion: SES_REGION,
      stacks: { [`${EMAIL_STACK_NAME}@${SES_REGION}`]: "ROLLBACK_COMPLETE" },
      emailTemplate: {
        Resources: {
          B: {
            Type: "AWS::S3::Bucket",
            DeletionPolicy: "Retain",
            Properties: { BucketName: "diveday-inbound-mail" },
          },
        },
      },
    });
    const result = run(directory, ...teardown, "--from-step", "4");

    expect(result.status).toBe(0);
    const log = awsLog(directory);
    expect(log).toContain(`delete-stack --stack-name ${EMAIL_STACK_NAME} --region ${SES_REGION}`);
    expect(log).toContain(`delete-bucket --bucket diveday-inbound-mail --region ${SES_REGION}`);
    expect(result.stdout).toContain("Deleted bucket diveday-inbound-mail");
    expect(result.stdout).toContain("1 of them went just now");
    // The synth was of the email stack, not the main one.
    expect(pnpmLog(directory)).toContain("infra:synth DiveDayEmail --quiet");
  });

  it("refuses to sweep a retained bucket that lives in another region", () => {
    const directory = fixture({
      resourcesExist: true,
      bucketRegion: OLD_REGION,
      emailTemplate: {
        Resources: {
          B: {
            Type: "AWS::S3::Bucket",
            DeletionPolicy: "Retain",
            Properties: { BucketName: "diveday-inbound-mail" },
          },
        },
      },
    });
    const result = run(directory, ...teardown, "--from-step", "4");

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("bucket diveday-inbound-mail");
    expect(result.stderr).toContain("not this create's to delete");
    const log = awsLog(directory);
    expect(log).not.toContain("delete-bucket");
    expect(log).not.toContain("delete-objects");
    expect(pnpmLog(directory)).not.toContain("infra:deploy DiveDayEmail");
  });
});
