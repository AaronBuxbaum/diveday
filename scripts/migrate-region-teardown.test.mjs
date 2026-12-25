// What the teardown deletes, what it leaves alone, and which deploy failures it waits out.

import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { PRIMARY_REGION } from "../config/aws-regions.mjs";
import {
  awsLog,
  directories,
  fixture,
  OLD_REGION,
  pnpmLog,
  run,
} from "./migrate-region.fixtures.mjs";

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

describe("infra:migrate-region tearing down the old region", () => {
  it("runs the deploys in order when the old estate is already gone", () => {
    const directory = fixture({ resourcesExist: false });
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
    );

    expect(result.status).toBe(0);
    // Nothing was there, so nothing was deleted and no confirmation was needed:
    // re-running a half-finished migration has to be safe, or an operator who
    // hits a DELETE_FAILED half way has no way back in.
    const log = awsLog(directory);
    expect(log).not.toContain("delete-stack");
    expect(log).not.toContain("delete-bucket");

    // The main stack alone before the other two, because its own per-region
    // deploy grants come from it -- deploying all three first fails on an
    // AccessDenied that reads as a broken trust policy.
    //
    // Filtered rather than indexed: the orphaned-log-group sweep also shells
    // out to pnpm, and an assertion that counts lines breaks every time
    // something else legitimately runs.
    const commands = pnpmLog(directory)
      .trim()
      .split("\n")
      .filter((line) => line.startsWith("infra:bootstrap") || line.startsWith("infra:deploy"));
    expect(commands[0]).toContain("infra:bootstrap --confirm-account 123456789012");
    expect(commands[1]).toContain("infra:deploy DiveDay --");
    // The email stack alone next, through the same retry as the main one, and
    // only then all three.
    expect(commands[2]).toContain("infra:deploy DiveDayEmail --");
    expect(commands.at(-1)).toBe("infra:deploy --require-approval never");
  });

  it("sweeps versions and delete markers, not just the current objects", () => {
    // The exact shape `aws s3api list-object-versions` answers with. The first
    // version of the sweep asked the CLI for `{Objects: [].{...}}`, which is a
    // flatten over an array applied to this hash -- it matched nothing, every
    // round read zero objects, and the sweep reported success having deleted
    // nothing. The bucket then failed delete-bucket with BucketNotEmpty.
    const directory = fixture({
      resourcesExist: true,
      bucketPages: [
        {
          Versions: [
            { Key: "exports/2026-09-01/blue-mantis.zip", VersionId: "v1", Size: 12 },
            { Key: "exports/2026-09-01/blue-mantis.zip", VersionId: "v0", Size: 11 },
          ],
          DeleteMarkers: [{ Key: "exports/2026-08-25/gone.zip", VersionId: "dm1" }],
        },
      ],
    });
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
      "--confirm-teardown",
      OLD_REGION,
    );

    const log = awsLog(directory);
    const call = log.split("\n").find((line) => line.includes("delete-objects"));
    expect(call).toBeDefined();
    // Both non-current versions by id, and the delete marker with them. A
    // bucket whose only remaining objects are delete markers is still not empty.
    expect(call).toContain('"VersionId":"v1"');
    expect(call).toContain('"VersionId":"v0"');
    expect(call).toContain('"VersionId":"dm1"');
    expect(call).toContain("exports/2026-08-25/gone.zip");
    // Nothing but Key and VersionId: delete-objects rejects a payload carrying
    // the Size and LastModified the listing also returns.
    expect(call).not.toContain('"Size"');

    // This fixture reports every bucket as still present however many times it
    // is asked, so the run ends on the guard that refuses to hand a half-freed
    // set of global names to the next step. That refusal is the point.
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Still taken");
  });

  it("waits and retries while S3 has not freed the deleted bucket names", () => {
    // The failure this covers: step 1 deletes the buckets and confirms the
    // names answer as gone, then step 3 creates them and S3 answers 409
    // OperationAborted because its global namespace has not settled. head-bucket
    // saying 404 and create-bucket succeeding are not the same question.
    const directory = fixture({
      deployFailures: 2,
      stackEventReasons: [
        "A conflicting conditional operation is currently in progress against this resource. Please try again.",
      ],
    });
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
      "--confirm-teardown",
      OLD_REGION,
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("S3 has not freed the bucket names yet");
    // Two failed attempts then a success, and only then the rest of the run.
    const deploys = pnpmLog(directory).trim().split("\n");
    expect(deploys.filter((line) => line.startsWith("infra:deploy DiveDay "))).toHaveLength(3);
    expect(deploys.at(-1)).toBe("infra:deploy --require-approval never");
  });

  it("gives up rather than retrying a deploy that failed for another reason", () => {
    // No bucket-conflict reason in the stack events, so the failure is real and
    // retrying it would turn one error into half an hour of silence.
    const directory = fixture({
      deployFailures: 1,
      stackEventReasons: ["Resource handler returned message: not authorized"],
    });
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
      "--confirm-teardown",
      OLD_REGION,
    );

    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain("S3 has not freed the bucket names yet");
    expect(pnpmLog(directory).match(/infra:deploy DiveDay /g)).toHaveLength(1);
  });

  it("stops with the real reason when a leftover log group will not delete", () => {
    // The failure that survived three fixes: `awsMaybe` swallowed every error,
    // so a delete refused for any reason counted the same as a log group that
    // was never there, and the sweep printed "no leftover log groups" either
    // way. The deploy then failed on exactly the names the sweep said it had
    // handled.
    const directory = fixture({
      template: {
        Resources: {
          L: {
            Type: "AWS::Logs::LogGroup",
            Properties: { LogGroupName: "/aws/lambda/diveday-access-key-pruner-provider" },
          },
        },
      },
      logGroupsPresent: ["/aws/lambda/diveday-access-key-pruner-provider"],
      logGroupDeleteError: "AccessDeniedException: not authorized to perform logs:DeleteLogGroup",
    });
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
      "--confirm-teardown",
      OLD_REGION,
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Could not remove 1 thing(s) the last create left behind");
    expect(result.stderr).toContain("/aws/lambda/diveday-access-key-pruner-provider");
    // The reason AWS gave, not a reason this script invented.
    expect(result.stderr).toContain("logs:DeleteLogGroup");
    // And it stops rather than deploying into a failure it already knows about.
    expect(pnpmLog(directory)).not.toContain("infra:deploy DiveDay");
  });

  it("deletes a leftover log group and says so, counting the ones already gone", () => {
    const directory = fixture({
      template: {
        Resources: {
          A: {
            Type: "AWS::Logs::LogGroup",
            Properties: { LogGroupName: "/aws/lambda/diveday-access-key-pruner-provider" },
          },
          B: { Type: "AWS::Logs::LogGroup", Properties: { LogGroupName: "/diveday/app" } },
        },
      },
      // Only the first is there; the second must not be reported as deleted.
      logGroupsPresent: ["/aws/lambda/diveday-access-key-pruner-provider"],
    });
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
      "--confirm-teardown",
      OLD_REGION,
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "Deleted log group /aws/lambda/diveday-access-key-pruner-provider",
    );
    expect(result.stdout).toContain("1 deleted, 1 already gone, 0 refused, of 2");
  });

  it("clears a REVIEW_IN_PROGRESS stack and sweeps, rather than reading it as healthy", () => {
    // The status that cost three runs. CloudFormation puts a brand-new stack in
    // REVIEW_IN_PROGRESS the moment cdk deploy makes a change set for it, and
    // leaves it there when the change set fails validation -- which is exactly
    // what "log group already exists" is. Every attempt left one behind, and
    // the next attempt read a status it did not recognise, called the stack
    // healthy, and returned without ever sweeping.
    const directory = fixture({
      stackStatus: "REVIEW_IN_PROGRESS",
      template: {
        Resources: {
          L: {
            Type: "AWS::Logs::LogGroup",
            Properties: { LogGroupName: "/aws/lambda/diveday-sns-sms-delivery-status-attributes" },
          },
        },
      },
      logGroupsPresent: ["/aws/lambda/diveday-sns-sms-delivery-status-attributes"],
    });
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
      "--confirm-teardown",
      OLD_REGION,
      // From step 3: step 1 would delete the old region's stack and the
      // fixture's single stack status would follow it, which is not the state
      // under test here.
      "--from-step",
      "3",
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("is REVIEW_IN_PROGRESS, which holds no resources");
    expect(awsLog(directory)).toContain("delete-stack --stack-name diveday-infra");
    // And having cleared it, the sweep actually runs.
    expect(result.stdout).toContain(
      "Deleted log group /aws/lambda/diveday-sns-sms-delivery-status-attributes",
    );
  });

  it("leaves a deployed stack and its log groups alone", () => {
    const directory = fixture({
      stackStatus: "CREATE_COMPLETE",
      template: {
        Resources: {
          L: { Type: "AWS::Logs::LogGroup", Properties: { LogGroupName: "/diveday/app" } },
        },
      },
      logGroupsPresent: ["/diveday/app"],
    });
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
      "--confirm-teardown",
      OLD_REGION,
      // From step 3: step 1 would delete the old region's stack and the
      // fixture's single stack status would follow it, which is not the state
      // under test here.
      "--from-step",
      "3",
    );

    expect(result.status).toBe(0);
    // An update, so the log groups belong to the stack. Deleting them would be
    // vandalism, and deleting the stack would be worse.
    const log = awsLog(directory);
    expect(log).not.toContain("delete-log-group");
    expect(log).not.toContain("delete-stack --stack-name diveday-infra");
  });

  it("stops on a stack status it does not recognise instead of guessing", () => {
    const directory = fixture({ stackStatus: "UPDATE_IN_PROGRESS" });
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
      "--confirm-teardown",
      OLD_REGION,
      // From step 3: step 1 would delete the old region's stack and the
      // fixture's single stack status would follow it, which is not the state
      // under test here.
      "--from-step",
      "3",
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("is UPDATE_IN_PROGRESS");
    expect(result.stderr).toContain("does not know how to prepare");
    expect(awsLog(directory)).not.toContain("delete-stack --stack-name diveday-infra");
  });

  it("purges a retained secret the rolled-back create kept, rather than scheduling it", () => {
    // The failure after the log groups were fixed. DatabaseDumpConnection is
    // RemovalPolicy.RETAIN, so CloudFormation keeps the secret when a create
    // rolls back, and the next create answers AlreadyExists on its name. A
    // delete with a recovery window would not help either: a secret pending
    // deletion still holds its name for the whole window.
    const directory = fixture({
      template: {
        Resources: {
          S: {
            Type: "AWS::SecretsManager::Secret",
            DeletionPolicy: "Retain",
            Properties: { Name: "diveday/database-url-unpooled" },
          },
        },
      },
      secretPresent: "diveday/database-url-unpooled",
    });
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
      "--confirm-teardown",
      OLD_REGION,
      "--from-step",
      "3",
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Deleted secret diveday/database-url-unpooled");
    const log = awsLog(directory);
    expect(log).toContain("delete-secret --secret-id diveday/database-url-unpooled");
    expect(log).toContain("--force-delete-without-recovery");
  });

  it("waits before deploying when the sweep just freed a bucket name", () => {
    // The sweep deletes the retained buckets and the deploy recreates them
    // seconds later, so the migration was reliably racing itself: S3 frees a
    // bucket name minutes after the delete, and every run burned a create, a
    // rollback and a fresh set of orphans on the way to noticing.
    const directory = fixture({
      template: {
        Resources: {
          B: {
            Type: "AWS::S3::Bucket",
            DeletionPolicy: "Retain",
            Properties: { BucketName: "diveday-backups" },
          },
        },
      },
      resourcesExist: true,
      // Where a rolled-back create in the new region would have left it.
      bucketRegion: PRIMARY_REGION,
      stackStatus: "",
    });
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
      "--confirm-teardown",
      OLD_REGION,
      "--from-step",
      "3",
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Deleted bucket diveday-backups");
    expect(result.stdout).toContain("before deploying");
    expect(result.stdout).toContain("1 of them went just now");
  });
});
