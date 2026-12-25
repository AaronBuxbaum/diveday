import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  EMAIL_STACK_NAME,
  MAIN_STACK_NAME,
  PRIMARY_REGION,
  SES_REGION,
} from "../config/aws-regions.mjs";
import {
  awsLog,
  directories,
  fixture,
  OLD_REGION,
  pnpmLog,
  run,
  teardown,
} from "./migrate-region.fixtures.mjs";
import {
  mailLeavesWithTheEstate,
  regionFromLocationConstraint,
  settlingKind,
} from "./migrate-region-rules.mjs";

/**
 * The one script in this repository that deletes production-shaped resources.
 *
 * What is pinned here is not that the happy path works -- it is that the
 * dangerous paths refuse. A default run must touch nothing; a run against the
 * region the estate is already in must refuse rather than tear down what it
 * just built; and a mismatched account confirmation must stop before the first
 * delete rather than after it.
 */

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

describe("infra:migrate-region", () => {
  it("reports what it would delete and changes nothing without --execute", () => {
    const directory = fixture({ resourcesExist: true });
    const result = run(directory, "--from", OLD_REGION, "--confirm-account", "123456789012");

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("This was an inventory. Nothing has been changed.");
    // The whole point of the default. A dry run that deleted one thing would be
    // worse than no dry run at all, because it would be trusted.
    const log = awsLog(directory);
    expect(log).not.toContain("delete-stack");
    expect(log).not.toContain("delete-bucket");
    expect(log).not.toContain("delete-secret");
    expect(log).not.toContain("delete-objects");
    expect(log).not.toContain("s3 rm");
    expect(pnpmLog(directory)).toBe("");
  });

  it("names the account and the direction of travel before anything else", () => {
    const directory = fixture({ resourcesExist: true });
    const result = run(directory, "--from", OLD_REGION, "--confirm-account", "123456789012");

    expect(result.stdout).toContain(`${OLD_REGION} -> ${PRIMARY_REGION}`);
    expect(result.stdout).toContain("Account 123456789012");
    // Read off the caller identity, never assumed: the failure this prevents is
    // tearing down the estate in somebody else's account.
    expect(awsLog(directory)).toContain("diveday-admin:sts get-caller-identity");
  });

  it("refuses a --from that is already the destination", () => {
    const directory = fixture();
    const result = run(directory, "--from", PRIMARY_REGION, "--execute");

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Nothing to migrate");
    // Refused before sign-in, so a mistyped --from cannot even reach AWS.
    expect(pnpmLog(directory)).toBe("");
  });

  it("refuses when the confirmed account is not the signed-in one", () => {
    const directory = fixture({ resourcesExist: true });
    const result = run(directory, "--from", OLD_REGION, "--confirm-account", "210987654321");

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Refusing to run against account 123456789012");
    const log = awsLog(directory);
    expect(log).not.toContain("delete-stack");
    expect(log).not.toContain("delete-bucket");
  });

  it("refuses to delete non-interactively without the teardown flag", () => {
    const directory = fixture({ resourcesExist: true });
    // --confirm-account alone is deliberately not enough. It asserts which
    // account, which is a thing somebody might pass in a wrapper script for
    // safety; a flag whose name says "check this is the right account" must
    // never also mean "yes, empty the backup bucket".
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Refusing to delete anything non-interactively");
    expect(result.stderr).toContain(`--confirm-teardown ${OLD_REGION}`);
    const log = awsLog(directory);
    expect(log).not.toContain("delete-stack");
    expect(log).not.toContain("delete-objects");
    expect(log).not.toContain("delete-bucket");
  });

  it("refuses a teardown flag naming a different region than --from", () => {
    const directory = fixture({ resourcesExist: true });
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
      "--confirm-teardown",
      "eu-west-1",
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Refusing to delete anything non-interactively");
    expect(awsLog(directory)).not.toContain("delete-objects");
  });

  it("refuses a --from-step outside the five steps", () => {
    const directory = fixture();
    const result = run(directory, "--from", OLD_REGION, "--execute", "--from-step", "9");

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--from-step must be a step number between 1 and 5");
  });
});

describe("infra:migrate-region's inventory", () => {
  it("hands back the manual steps a script cannot do", () => {
    const directory = fixture({ resourcesExist: false });
    const result = run(
      directory,
      "--from",
      OLD_REGION,
      "--execute",
      "--confirm-account",
      "123456789012",
    );

    // Each of these is a way for the migration to look finished and not be.
    expect(result.stdout).toContain("set-active-receipt-rule-set");
    expect(result.stdout).toContain("production-access request");
    expect(result.stdout).toContain("10DLC");
    expect(result.stdout).toContain("three alarm subscription emails");
    // Amazon Location's Places API is not served everywhere, and an unserved
    // region fails in DNS with nothing to read -- so the migration says to
    // check it rather than letting the address card go quiet.
    expect(result.stdout).toContain("geo-places search-text");
    expect(result.stdout).toContain("docs/engineering/region-migration.md");
  });

  it("says which step it starts at before it does anything", () => {
    // A missing or mistyped --from-step is otherwise discovered by what the
    // run deletes first.
    const fromThree = fixture();
    const resumed = run(fromThree, ...teardown, "--from-step", "3");
    expect(resumed.stdout).toContain("Starting at step 3 of 5.");

    const fromOne = fixture();
    const fresh = run(fromOne, ...teardown);
    expect(fresh.stdout).toContain("Starting at step 1 of 5.");
    expect(fresh.stdout.indexOf("Starting at step 1 of 5.")).toBeLessThan(
      fresh.stdout.indexOf("Step 1/5"),
    );
  });

  it.each([
    [MAIN_STACK_NAME, PRIMARY_REGION, "CREATE_COMPLETE"],
    [EMAIL_STACK_NAME, SES_REGION, "ROLLBACK_COMPLETE"],
  ])("refuses step 1 when %s already exists in %s", (stackName, region, status) => {
    // The 2026-09-26 re-run. Every name step 1 looks for was the new estate's,
    // so it emptied and deleted the new buckets and then told the operator to
    // delete the new stack's IAM users by hand.
    const directory = fixture({
      resourcesExist: true,
      bucketRegion: PRIMARY_REGION,
      stacks: { [`${stackName}@${region}`]: status },
      activeRuleSet: "diveday-inbound",
    });
    const result = run(directory, ...teardown);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${stackName} in ${region} is ${status}`);
    expect(result.stderr).toContain("identifies the old estate by global name");
    expect(result.stderr).toContain("--from-step 3");
    expect(result.stderr).not.toContain("by hand");
    const log = awsLog(directory);
    expect(log).not.toContain("delete-objects");
    expect(log).not.toContain("delete-bucket");
    expect(log).not.toContain("delete-stack");
    expect(log).not.toContain("delete-secret");
    expect(log).not.toContain("set-active-receipt-rule-set");
    expect(pnpmLog(directory)).toBe("");
  });

  it("names the new estate in the inventory and says step 1 will refuse", () => {
    const directory = fixture({
      stacks: { [`${MAIN_STACK_NAME}@${PRIMARY_REGION}`]: "UPDATE_COMPLETE" },
    });
    const result = run(directory, "--from", OLD_REGION, "--confirm-account", "123456789012");

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`new estate: ${MAIN_STACK_NAME} in ${PRIMARY_REGION}`);
    expect(result.stdout).toContain("step 1 will refuse. Resume with --from-step 3");
  });

  it("never empties or deletes a same-named bucket that lives outside --from", () => {
    // Global names, regional buckets. diveday-media answering head-bucket
    // says somebody holds the name; only get-bucket-location says it is not
    // the old estate.
    const directory = fixture({
      resourcesExist: true,
      bucketLocations: { "diveday-media": PRIMARY_REGION },
    });
    const result = run(directory, ...teardown);

    const log = awsLog(directory).split("\n");
    const touching = (bucket) =>
      log.filter(
        (line) =>
          line.includes(`--bucket ${bucket}`) &&
          (line.includes("delete-") || line.includes("list-object-versions")),
      );
    expect(touching("diveday-media")).toEqual([]);
    // The old region's buckets are still emptied and deleted, so the check
    // above is not passing because nothing ran.
    expect(touching("diveday-backups").length).toBeGreaterThan(0);
    expect(log.some((line) => line.includes("delete-bucket --bucket diveday-backups"))).toBe(true);

    expect(result.stdout).toContain(
      `same-named buckets elsewhere, left alone: diveday-media (${PRIMARY_REGION})`,
    );
    // The fake keeps every name held, so the run ends on the check -- and the
    // two kinds of "still taken" read differently.
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Still taken in ${OLD_REGION}`);
    expect(result.stderr).toContain(
      `Still taken by something outside ${OLD_REGION}: diveday-media (${PRIMARY_REGION})`,
    );
    expect(result.stderr).toContain("Stop and find out what does");
    expect(result.stderr).not.toContain("by hand");
  });

  it("leaves every bucket alone when all of them are in the new region", () => {
    const directory = fixture({ resourcesExist: true, bucketRegion: PRIMARY_REGION });
    const result = run(directory, ...teardown);

    const log = awsLog(directory);
    expect(log).not.toContain("delete-objects");
    expect(log).not.toContain("delete-bucket");
    expect(log).not.toContain("list-object-versions");
    expect(result.stdout).toContain(`buckets in ${OLD_REGION}: none`);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Still taken by something outside");
  });
});

describe("the migration's decisions", () => {
  it("tears the email stack down only when mail is leaving too", () => {
    expect(mailLeavesWithTheEstate({ oldRegion: "us-east-2", sesRegion: "us-east-1" })).toBe(true);
    // Mail staying put: its stack and its inbound bucket are live, and a
    // PRIMARY_REGION move must never touch either.
    expect(mailLeavesWithTheEstate({ oldRegion: "us-east-2", sesRegion: "us-east-2" })).toBe(false);
  });

  it("reads S3's location answers as regions", () => {
    expect(regionFromLocationConstraint(null)).toBe("us-east-1");
    expect(regionFromLocationConstraint("")).toBe("us-east-1");
    expect(regionFromLocationConstraint("EU")).toBe("eu-west-1");
    expect(regionFromLocationConstraint("us-east-2")).toBe("us-east-2");
    // No field at all is "could not tell", never us-east-1.
    expect(regionFromLocationConstraint(undefined)).toBeNull();
  });

  it("retries only AWS catching up, never a real failure", () => {
    expect(
      settlingKind([
        "Could not publish to bucket diveday-inbound-mail. Your bucket must be in the same region as your Amazon SES configuration.",
      ]),
    ).toBe("ses-bucket-region");
    expect(settlingKind(["OperationAborted"])).toBe("bucket-name");
    expect(settlingKind(["Resource handler returned message: not authorized"])).toBeNull();
    expect(settlingKind([])).toBeNull();
  });
});
