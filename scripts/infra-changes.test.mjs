import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { changesTo, synthesizedStacks } from "./infra-changes.mjs";

const directory = mkdtempSync(path.join(tmpdir(), "infra-changes-"));
const account = "$" + "{AWS::AccountId}";
writeFileSync(
  path.join(directory, "Site.template.json"),
  JSON.stringify({
    Parameters: { Serial: { Type: "String" } },
    Resources: { Media: { Type: "AWS::S3::Bucket" } },
  }),
);
writeFileSync(
  path.join(directory, "manifest.json"),
  JSON.stringify({
    artifacts: {
      "Site.assets": { type: "cdk:asset-manifest" },
      Site: {
        type: "aws:cloudformation:stack",
        environment: "aws://unknown-account/us-east-1",
        properties: {
          stackName: "site",
          templateFile: "Site.template.json",
          stackTemplateAssetObjectUrl: `s3://assets-${account}-us-east-1/abc.json`,
          cloudFormationExecutionRoleArn: `arn:aws:iam::${account}:role/exec`,
        },
      },
    },
  }),
);
const [stack] = synthesizedStacks(directory, "111122223333");

function fakeAws({ set = {}, stacks = [{ Parameters: [] }] } = {}) {
  const calls = [];
  const call = (args) => {
    calls.push(args);
    if (args[1] === "describe-stacks") {
      if (stacks.length === 0) throw new Error("Stack with id site does not exist");
      return { Stacks: stacks };
    }
    if (args[1] === "create-change-set") return { Id: "set-1" };
    if (args[1] === "describe-change-set") return set;
    return null;
  };
  return { calls, call, named: (name) => calls.find((args) => args[1] === name) };
}
const compare = (aws) => changesTo(stack, "diff", aws.call, () => {});

describe("changesTo", () => {
  it("names the changes AWS found, whatever the resource type", () => {
    const aws = fakeAws({
      set: {
        Status: "CREATE_COMPLETE",
        Changes: [
          {
            ResourceChange: {
              Action: "Modify",
              ResourceType: "AWS::S3::Bucket",
              LogicalResourceId: "Media",
              Replacement: "True",
            },
          },
          {
            ResourceChange: {
              Action: "Remove",
              ResourceType: "Custom::Provider",
              LogicalResourceId: "Old",
            },
          },
          {
            ResourceChange: {
              Action: "Modify",
              ResourceType: "AWS::CDK::Metadata",
              LogicalResourceId: "CDKMetadata",
            },
          },
        ],
      },
    });
    expect(compare(aws)).toEqual([
      { action: "Modify", type: "AWS::S3::Bucket", id: "Media", replacement: "True" },
      { action: "Remove", type: "Custom::Provider", id: "Old", replacement: "False" },
    ]);
    expect(aws.named("delete-change-set")).toContain("set-1");
  });

  it("writes the template only to its own folder, and never runs the change set", () => {
    const aws = fakeAws({ set: { Status: "CREATE_COMPLETE", Changes: [] } });
    compare(aws);
    const key = aws.named("put-object")[5];
    expect(key).toMatch(/^diff\/[0-9a-f]{64}\.json$/);
    expect(aws.named("create-change-set").join(" ")).toContain(
      `https://assets-111122223333-us-east-1.s3.us-east-1.amazonaws.com/${key}`,
    );
    expect(aws.named("execute-change-set")).toBeUndefined();
  });

  it("keeps the deployed value of a parameter the template still has, and drops the others", () => {
    const aws = fakeAws({
      stacks: [{ Parameters: [{ ParameterKey: "Serial" }, { ParameterKey: "Gone" }] }],
      set: { Status: "CREATE_COMPLETE", Changes: [] },
    });
    compare(aws);
    const sent = aws.named("create-change-set").join(" ");
    expect(sent).toContain("ParameterKey=Serial,UsePreviousValue=true");
    expect(sent).not.toContain("Gone");
  });

  it("reads an empty change set as no change", () => {
    const aws = fakeAws({
      set: { Status: "FAILED", StatusReason: "The submitted information didn't contain changes." },
    });
    expect(compare(aws)).toEqual([]);
  });

  it.each(["FAILED", "CREATE_IN_PROGRESS"])(
    "refuses to answer when the change set ends %s, so no failure reads as safe",
    (Status) => {
      const aws = fakeAws({ set: { Status, StatusReason: "Access denied", Changes: [] } });
      expect(() => compare(aws)).toThrow(Status);
    },
  );

  it("counts everything in a stack that does not exist yet as an addition", () => {
    expect(compare(fakeAws({ stacks: [] }))).toEqual([
      { action: "Add", type: "AWS::S3::Bucket", id: "Media", replacement: "False" },
    ]);
  });
});
