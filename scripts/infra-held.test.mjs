import { describe, expect, it } from "vitest";
import { heldChanges } from "./infra-held.mjs";

const alarm = "[-] AWS::CloudWatch::Alarm DiveDay/Old OldAlarm1234 destroy";
const bucket = "[~] AWS::S3::Bucket DiveDay/Media Media1234 replace";
const maybe = "[~] AWS::S3::Bucket DiveDay/Media Media1234 may be replaced";
const credentials =
  "[~] AWS::SecretsManager::Secret DiveDay/CredentialsEnvDocument CredentialsEnvDocument5F0A";

describe("heldChanges", () => {
  it("holds a removal, a replacement and a possible replacement", () => {
    const diff = ["Stack DiveDay", alarm, `\u001b[33m${bucket}\u001b[39m`, maybe].join("\n");
    expect(heldChanges(diff)).toEqual([alarm, bucket, maybe]);
  });

  it("lets additions and edits in place through", () => {
    const diff = [
      "[+] AWS::S3::Bucket DiveDay/New New1234",
      "[~] AWS::Lambda::Function DiveDay/Cron Cron1234",
      " └─ [~] Description: destroy",
    ].join("\n");
    expect(heldChanges(diff, { unattended: true })).toEqual([]);
  });

  it("lets a budget change, which AWS can only make by replacing it", () => {
    expect(heldChanges("[~] AWS::Budgets::Budget DiveDay/Cap Cap1234 replace")).toEqual([]);
  });

  it("lets a subscription be replaced, and holds its removal", () => {
    const removed = "[-] AWS::SNS::Subscription DiveDay/Hook Hook1234 destroy";
    const diff = ["[~] AWS::SNS::Subscription DiveDay/Hook Hook1234 replace", removed].join("\n");
    expect(heldChanges(diff)).toEqual([removed]);
  });

  it("holds a credentials change only when nobody is watching, since Vercel must be sent it", () => {
    expect(heldChanges(credentials)).toEqual([]);
    expect(heldChanges(credentials, { unattended: true })).toEqual([credentials]);
  });
});
