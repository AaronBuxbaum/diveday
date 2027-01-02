import { describe, expect, it } from "vitest";
import { heldChanges } from "./infra-held.mjs";

const change = (action, type, id, replacement = "False") => ({ action, type, id, replacement });
const held = (changes, options) => heldChanges([{ stack: "DiveDay", changes }], options);

describe("heldChanges", () => {
  it("holds a removal of any type, a replacement and a possible replacement", () => {
    expect(
      held([
        change("Remove", "AWS::CloudWatch::Alarm", "Old"),
        change("Remove", "Custom::AWSCDKOpenIdConnectProvider", "Provider"),
        change("Modify", "AWS::S3::Bucket", "Media", "True"),
        change("Modify", "AWS::S3::Bucket", "Dumps", "Conditional"),
      ]),
    ).toEqual([
      "Remove: AWS::CloudWatch::Alarm DiveDay/Old",
      "Remove: Custom::AWSCDKOpenIdConnectProvider DiveDay/Provider",
      "Replace: AWS::S3::Bucket DiveDay/Media",
      "May replace: AWS::S3::Bucket DiveDay/Dumps",
    ]);
  });

  it("holds an action it does not know", () => {
    expect(held([change("Dynamic", "AWS::S3::Bucket", "Media")])).toHaveLength(1);
  });

  it("lets additions and edits in place through", () => {
    expect(
      held(
        [
          change("Add", "AWS::S3::Bucket", "New"),
          change("Modify", "AWS::Lambda::Function", "Cron"),
        ],
        { unattended: true },
      ),
    ).toEqual([]);
  });

  it.each(["AWS::Budgets::Budget", "AWS::SNS::Subscription"])(
    "lets a %s be replaced, and holds its removal",
    (type) => {
      expect(held([change("Modify", type, "Thing", "True")])).toEqual([]);
      expect(held([change("Remove", type, "Thing")])).toHaveLength(1);
    },
  );

  it("holds a credentials change only when nobody is watching, since Vercel must be sent it", () => {
    const credentials = [
      change("Modify", "AWS::SecretsManager::Secret", "CredentialsEnvDocument5F0A"),
    ];
    expect(held(credentials)).toEqual([]);
    expect(held(credentials, { unattended: true })).toHaveLength(1);
  });
});
