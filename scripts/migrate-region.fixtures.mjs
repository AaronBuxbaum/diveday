// A temporary home with fake `aws` and `pnpm` commands, and the run against it.

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRIMARY_REGION } from "../config/aws-regions.mjs";

/** Any region that is not PRIMARY_REGION: the one the estate is being moved out of. */
export const OLD_REGION = PRIMARY_REGION === "us-east-2" ? "us-east-1" : "us-east-2";

export const directories = [];

/** A fully authorized non-interactive run against the old region. */
export const teardown = [
  "--from",
  OLD_REGION,
  "--execute",
  "--confirm-account",
  "123456789012",
  "--confirm-teardown",
  OLD_REGION,
];

/**
 * A fake `aws` that answers STS and reports every other resource as absent, so
 * the inventory comes back empty and `--execute` needs no interactive
 * confirmation. `exit 1` is how the real CLI reports a missing stack, bucket,
 * user or secret, and it is what `awsMaybe` reads as "already gone".
 *
 * `delete-stack` makes the following `describe-stacks` fail, which is what
 * CloudFormation itself does and what lets the deletion poll terminate. A fake
 * that kept answering would hang the test for the poll's full 45-minute
 * deadline rather than failing it.
 */
export function fixture({
  resourcesExist = false,
  bucketPages = [],
  stackEventReasons = [],
  deployFailures = 0,
  stackStatus = null,
  template = null,
  logGroupsPresent = null,
  logGroupDeleteError = null,
  secretPresent = null,
  // Where get-bucket-location puts every bucket that exists, unless
  // bucketLocations names that one. The old region by default, so a fixture
  // that says resources exist describes the old estate, as it always has.
  bucketRegion = OLD_REGION,
  bucketLocations = {},
  // Stacks present in one region only, keyed "<stack name>@<region>". Checked
  // before stackStatus, which answers for every stack in every region.
  stacks = {},
  activeRuleSet = null,
  emailDeployFailures = 0,
  emailTemplate = null,
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), "diveday-migrate-"));
  directories.push(directory);
  const bin = join(directory, "bin");
  mkdirSync(bin, { recursive: true });
  // Each list-object-versions call answers the next page and then empties, so
  // the sweep terminates the way a real bucket makes it terminate.
  for (const [index, page] of bucketPages.entries()) {
    writeFileSync(join(directory, `page-${index}.json`), JSON.stringify(page));
  }
  // The documented describe-stack-events shape, not a --query projection: the
  // detector parsed a projected shape once, threw, caught, and reported "no
  // reasons", so the retry never fired.
  writeFileSync(
    join(directory, "stack-events.json"),
    JSON.stringify({
      StackEvents: stackEventReasons.map((reason) => ({ ResourceStatusReason: reason })),
    }),
  );
  writeFileSync(join(directory, "stack-status"), stackStatus ?? "");
  if (logGroupsPresent) {
    writeFileSync(join(directory, "log-groups-present"), logGroupsPresent.join("\t"));
  }
  writeFileSync(join(directory, "log-group-delete-error"), logGroupDeleteError ?? "");
  writeFileSync(join(directory, "secret-present"), secretPresent ?? "");
  writeFileSync(join(directory, "bucket-region"), bucketRegion);
  for (const [name, region] of Object.entries(bucketLocations)) {
    writeFileSync(join(directory, `location-${name}`), region);
  }
  for (const [key, status] of Object.entries(stacks)) {
    writeFileSync(join(directory, `stack-${key}`), status);
  }
  writeFileSync(join(directory, "active-rule-set"), activeRuleSet ?? "");
  // A real synthesized template when the test supplies one, written where the
  // cloud assembly puts it. `pnpm infra:synth` is faked, so the fixture stands
  // in for what it would have produced -- but the *filename* is the fixture's
  // own, and reading the wrong one is how the first version of the sweep
  // skipped itself while reporting that it had run.
  if (template) {
    mkdirSync(join(directory, "cdk.out"), { recursive: true });
    writeFileSync(join(directory, "cdk.out", "DiveDay.template.json"), JSON.stringify(template));
  }
  if (emailTemplate) {
    mkdirSync(join(directory, "cdk.out"), { recursive: true });
    writeFileSync(
      join(directory, "cdk.out", "DiveDayEmail.template.json"),
      JSON.stringify(emailTemplate),
    );
  }
  writeFileSync(
    join(bin, "aws"),
    `#!/bin/sh
printf '%s\\n' "$AWS_PROFILE:$*" >> "$DIVEDAY_AWS_LOG"
# The value after a flag, e.g. arg --region "$@".
arg() {
  flag=$1; shift
  while [ $# -gt 0 ]; do
    if [ "$1" = "$flag" ]; then printf '%s' "$2"; return 0; fi
    shift
  done
}
if [ "$2" = "get-bucket-location" ]; then
  ${resourcesExist ? "" : "exit 1"}
  b=$(arg --bucket "$@")
  if [ -f "$DIVEDAY_DIR/location-$b" ]; then r=$(cat "$DIVEDAY_DIR/location-$b"); else r=$(cat "$DIVEDAY_DIR/bucket-region"); fi
  # S3's own answer for us-east-1 is a null constraint, not the region's name.
  if [ "$r" = "us-east-1" ]; then printf '%s' '{"LocationConstraint": null}'; else printf '{"LocationConstraint": "%s"}' "$r"; fi
  exit 0
fi
if [ "$2" = "describe-active-receipt-rule-set" ]; then
  if [ -s "$DIVEDAY_DIR/active-rule-set" ]; then
    printf '{"Metadata":{"Name":"%s"},"Rules":[]}' "$(cat "$DIVEDAY_DIR/active-rule-set")"
  else
    printf '%s' '{}'
  fi
  exit 0
fi
if [ "$2" = "set-active-receipt-rule-set" ]; then
  : > "$DIVEDAY_DIR/active-rule-set"
  exit 0
fi
if [ "$2" = "describe-stack-events" ]; then
  cat "$DIVEDAY_DIR/stack-events.json"
  exit 0
fi
if [ "$1" = "sts" ]; then
  printf '%s' '{"Account":"123456789012","Arn":"arn:aws:iam::123456789012:role/admin"}'
  exit 0
fi
if [ "$2" = "delete-stack" ]; then
  rm -f "$DIVEDAY_DIR/stack-$(arg --stack-name "$@")@$(arg --region "$@")"
  : > "$DIVEDAY_DIR/stack-deleted"
  exit 0
fi
if [ "$2" = "describe-stacks" ]; then
  f="$DIVEDAY_DIR/stack-$(arg --stack-name "$@")@$(arg --region "$@")"
  if [ -f "$f" ]; then cat "$f"; exit 0; fi
fi
if [ "$2" = "describe-stacks" ] && [ -f "$DIVEDAY_DIR/stack-deleted" ]; then
  exit 1
fi
if [ "$2" = "describe-stacks" ]; then
  # Stack presence comes from stackStatus alone, never from resourcesExist.
  # Falling through to the catch-all made describe-stacks answer with empty
  # output, which the script correctly reads as a status it does not recognise.
  if [ -s "$DIVEDAY_DIR/stack-status" ]; then
    cat "$DIVEDAY_DIR/stack-status"
    exit 0
  fi
  exit 1
fi
if [ "$2" = "delete-secret" ]; then
  exit 0
fi
if [ "$2" = "describe-secret" ]; then
  if [ -s "$DIVEDAY_DIR/secret-present" ]; then cat "$DIVEDAY_DIR/secret-present"; exit 0; fi
  exit 1
fi
if [ "$2" = "describe-log-groups" ]; then
  if [ -f "$DIVEDAY_DIR/log-groups-present" ]; then cat "$DIVEDAY_DIR/log-groups-present"; fi
  exit 0
fi
if [ "$2" = "delete-log-group" ]; then
  if [ -s "$DIVEDAY_DIR/log-group-delete-error" ]; then
    cat "$DIVEDAY_DIR/log-group-delete-error" >&2
    exit 254
  fi
  exit 0
fi
if [ "$2" = "list-object-versions" ]; then
  n=$(cat "$DIVEDAY_PAGE_COUNTER" 2>/dev/null || echo 0)
  printf '%s' "$((n + 1))" > "$DIVEDAY_PAGE_COUNTER"
  if [ -f "$DIVEDAY_DIR/page-$n.json" ]; then cat "$DIVEDAY_DIR/page-$n.json"; else printf '%s' '{}'; fi
  exit 0
fi
${resourcesExist ? "exit 0" : "exit 1"}
`,
  );
  // Fails the first `deployFailures` *main-stack deploys*, as `cdk deploy` does
  // while S3 has not yet freed a bucket name, then succeeds. Scoped to that one
  // command on purpose: counting every pnpm call would fail the bootstrap in
  // step 2 and the run would never reach the deploy under test.
  writeFileSync(
    join(bin, "pnpm"),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$DIVEDAY_PNPM_LOG"
if [ "$1" = "infra:deploy" ] && [ "$2" = "DiveDay" ]; then
  n=$(cat "$DIVEDAY_DEPLOY_COUNTER" 2>/dev/null || echo 0)
  printf '%s' "$((n + 1))" > "$DIVEDAY_DEPLOY_COUNTER"
  if [ "$n" -lt ${deployFailures} ]; then exit 1; fi
fi
if [ "$1" = "infra:deploy" ] && [ "$2" = "DiveDayEmail" ]; then
  n=$(cat "$DIVEDAY_EMAIL_DEPLOY_COUNTER" 2>/dev/null || echo 0)
  printf '%s' "$((n + 1))" > "$DIVEDAY_EMAIL_DEPLOY_COUNTER"
  if [ "$n" -lt ${emailDeployFailures} ]; then exit 1; fi
fi
exit 0
`,
  );
  chmodSync(join(bin, "aws"), 0o755);
  chmodSync(join(bin, "pnpm"), 0o755);
  return directory;
}

export function run(directory, ...arguments_) {
  return spawnSync(
    process.execPath,
    [join(process.cwd(), "scripts", "migrate-region.mjs"), ...arguments_],
    {
      cwd: directory,
      env: {
        ...process.env,
        CI: "1",
        DIVEDAY_AWS_LOG: join(directory, "aws.log"),
        DIVEDAY_DIR: directory,
        DIVEDAY_PAGE_COUNTER: join(directory, "page-counter"),
        DIVEDAY_DEPLOY_COUNTER: join(directory, "deploy-counter"),
        DIVEDAY_EMAIL_DEPLOY_COUNTER: join(directory, "email-deploy-counter"),
        // Drives the retry loop without sleeping through its real five minutes.
        DIVEDAY_BUCKET_SETTLE_MS: "10",
        DIVEDAY_CDK_OUT: join(directory, "cdk.out"),
        DIVEDAY_PNPM_LOG: join(directory, "pnpm.log"),
        PATH: `${join(directory, "bin")}:${process.env.PATH}`,
      },
      encoding: "utf8",
    },
  );
}

export const awsLog = (directory) => readFileSync(join(directory, "aws.log"), "utf8");

export const pnpmLog = (directory) => {
  try {
    return readFileSync(join(directory, "pnpm.log"), "utf8");
  } catch {
    return "";
  }
};
