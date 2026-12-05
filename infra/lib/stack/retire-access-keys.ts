import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as cr from "aws-cdk-lib/custom-resources";
import type { InfraStack } from "../infra-stack";
import type { addBackups } from "./backups";
import type { addCdkDeployer } from "./cdk-deployer";
import type { addCostGuardrails } from "./cost-guardrails";
import type { addObservability } from "./observability";
import type { readPreamble } from "./preamble";
import type { addRegSuit } from "./reg-suit";
import type { addSesCredential } from "./ses-credential";
import { NODEJS_RUNTIME } from "./shared";
import type { addSms } from "./sms";

export function addRetireAccessKeys(
  this: InfraStack,
  ctx: ReturnType<typeof readPreamble> &
    ReturnType<typeof addRegSuit> &
    ReturnType<typeof addCdkDeployer> &
    ReturnType<typeof addCostGuardrails> &
    ReturnType<typeof addSesCredential> &
    ReturnType<typeof addSms> &
    ReturnType<typeof addBackups> &
    ReturnType<typeof addObservability>,
) {
  const { keyedUsers, mintedKeys } = ctx;
  // 14. Retire the access keys this stack did not create.
  //
  // Before this stack minted keys, seven of its eight users had theirs made by
  // hand with `aws iam create-access-key`. CloudFormation neither knows about
  // those nor deletes them, so the deploy that adds a managed key leaves each
  // such user holding two -- **IAM's ceiling is two per user, hard and not
  // adjustable.** Rotation replaces a key create-then-delete, so the next
  // `CredentialSerial` bump would call `CreateAccessKey` against a full user
  // and fail with `LimitExceeded`, on the day someone is rotating *because*
  // something leaked. Nothing surfaces it in the meantime: the deploy that
  // creates the second key succeeds.
  //
  // This was a numbered manual step for one draft, and a manual step is the
  // wrong shape for it -- the whole hazard is that nobody knows it is armed.
  // Making revocation something the system does is also what makes "revoke and
  // re-create" a usable answer to any future exposure, rather than a procedure
  // whose first attempt fails.
  //
  // **Two safety properties, and they are the reason this is safe to automate:**
  //
  //  1. It never touches a user with fewer than two keys, so it can never
  //     leave an identity with none. Nothing to do is the common case.
  //  2. It keeps the *newest* key and deletes the rest. CloudFormation created
  //     its key seconds earlier and the dependency below guarantees that
  //     ordering, so the newest is always the managed one.
  //
  // Deliberately NOT re-run on rotation. Its properties name the users, not
  // the key ids, so bumping `CredentialSerial` does not re-invoke it. If it
  // did, it would delete the outgoing key during the same update in which
  // CloudFormation is already deleting it -- a race with the stack's own
  // cleanup, for no gain: after this has run once, every user holds exactly
  // one key and rotation has the room it needs natively.
  const accessKeyPruner = new lambda.Function(this, "AccessKeyPruner", {
    functionName: "diveday-access-key-pruner",
    runtime: NODEJS_RUNTIME,
    handler: "index.handler",
    timeout: cdk.Duration.minutes(2),
    logGroup: new logs.LogGroup(this, "AccessKeyPrunerLogs", {
      logGroupName: "/aws/lambda/diveday-access-key-pruner",
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    }),
    code: lambda.Code.fromInline(`
const { IAMClient, ListAccessKeysCommand, DeleteAccessKeyCommand } = require("@aws-sdk/client-iam");
const iam = new IAMClient({});

exports.handler = async (event) => {
  // Nothing to do on delete: the stack's own keys go with the stack, and a key
  // this function already removed is not ours to restore.
  if (event.RequestType === "Delete") return {};

  const retired = [];
  for (const userName of event.ResourceProperties.UserNames) {
    const { AccessKeyMetadata = [] } = await iam.send(new ListAccessKeysCommand({ UserName: userName }));
    // One key is the steady state. Never act on it - deleting the only
    // credential an identity has is the one outcome worse than the surplus.
    if (AccessKeyMetadata.length < 2) continue;
    const [newest, ...stale] = [...AccessKeyMetadata].sort(
      (a, b) => new Date(b.CreateDate).getTime() - new Date(a.CreateDate).getTime(),
    );
    console.log("keeping " + userName + "/" + newest.AccessKeyId);
    for (const key of stale) {
      await iam.send(new DeleteAccessKeyCommand({ UserName: userName, AccessKeyId: key.AccessKeyId }));
      console.log("retired " + userName + "/" + key.AccessKeyId);
      retired.push(userName + "/" + key.AccessKeyId);
    }
  }
  return { Data: { Retired: retired.join(" ") || "none" } };
};
`),
  });

  accessKeyPruner.addToRolePolicy(
    new iam.PolicyStatement({
      sid: "RetireSurplusAccessKeys",
      actions: ["iam:ListAccessKeys", "iam:DeleteAccessKey"],
      // Only the eight identities this stack owns. It cannot reach a key on
      // any other user in the account, including a human's.
      resources: keyedUsers.map((keyedUser) => keyedUser.userArn),
    }),
  );

  const retireStrayAccessKeys = new cdk.CustomResource(this, "RetireStrayAccessKeys", {
    serviceToken: new cr.Provider(this, "AccessKeyPrunerProvider", {
      onEventHandler: accessKeyPruner,
      // The framework function's own group. `accessKeyPruner` already has a
      // bounded one; this is the wrapper around it, and it was the third
      // group in the account with no expiry.
      logGroup: new logs.LogGroup(this, "AccessKeyPrunerProviderLogs", {
        logGroupName: "/aws/lambda/diveday-access-key-pruner-provider",
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    }).serviceToken,
    properties: {
      // The user list, and only the user list. See the note above on why the
      // serial is deliberately absent.
      UserNames: keyedUsers.map((keyedUser) => keyedUser.userName),
    },
  });

  // Must run after every key exists, or "keep the newest" would keep a
  // hand-minted one and delete the managed key that had not been created yet.
  for (const mintedKey of mintedKeys) retireStrayAccessKeys.node.addDependency(mintedKey);

  new cdk.CfnOutput(this, "RetiredAccessKeys", {
    value: retireStrayAccessKeys.getAttString("Retired"),
    description:
      "Access keys this deploy revoked because the identity held more than one -- the hand-minted keys that predate CloudFormation-managed ones. 'none' is the steady state.",
  });
}
