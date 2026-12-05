import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import type { OffDotenvCredential } from "../credentials-document";
import type { InfraStack } from "../infra-stack";

export function readPreamble(this: InfraStack) {
  const bucketName = this.node.tryGetContext("bucketName") || "diveday-vrt";
  const userName = this.node.tryGetContext("userName") || "reg-suit-bot";

  // Every access key this stack mints is created by CloudFormation and its
  // value delivered through the credential hand-off secret (S16). Rotation is a
  // deploy, not a console visit: `AWS::IAM::AccessKey.Serial` may only ever be
  // incremented, and incrementing it makes CloudFormation replace the key --
  // create-then-delete, so the user is transiently at IAM's two-key ceiling
  // and never below one working key.
  //
  //   pnpm infra:deploy DiveDay --parameters CredentialSerial=2
  //
  // Naming the stack is not decoration: `--parameters` with no `STACK:`
  // qualifier is applied to every stack in the deploy, and the email stack
  // (S8) declares no parameters at all -- so an unqualified rotation would
  // rotate these keys and then fail on `Parameters: [CredentialSerial] do not
  // exist in the template`, leaving the operator to work out whether the
  // rotation happened. scripts/infra-deploy.mjs refuses that shape outright.
  //
  // **A CloudFormation parameter, not a `--context` value, and that is the
  // whole point.** Context is per-invocation: with `--context`, the deploy
  // *after* a rotation -- any unrelated deploy, run without the flag -- would
  // synthesize `Serial: 1` again, replace all eight keys, and silently delete
  // the freshly-placed ones. Email and SMS would start failing on
  // `InvalidClientTokenId` with nothing connecting it to the deploy. A stack
  // parameter is remembered by CloudFormation instead, and `cdk deploy`
  // defaults `--previous-parameters` to true, so omitting the flag keeps the
  // deployed value. Forgetting it is a no-op, which is the only safe way for
  // a footgun this destructive to behave.
  //
  // One serial for all eight rather than one each: the credentials leave in a
  // single document and land in the same four places, so a partial rotation
  // saves almost nothing, and eight template parameters would be eight more
  // things to keep straight for that almost-nothing.
  const credentialSerial = new cdk.CfnParameter(this, "CredentialSerial", {
    type: "Number",
    default: 1,
    minValue: 1,
    description:
      "Increment to rotate every access key this stack mints, then re-place the new values (see docs/engineering/manual-actions.md). Deploys that omit it keep the deployed value.",
  });

  /**
   * The value halves of one identity's credential, as CloudFormation tokens.
   *
   * `constructId` is passed rather than derived because `RegSuitUserAccessKey`
   * predates this helper, and changing its logical id would replace the key on
   * a *different* schedule than the serial does.
   */
  const mintedKeys: iam.CfnAccessKey[] = [];
  const keyedUsers: iam.User[] = [];
  const mintAccessKey = (constructId: string, user: iam.User) => {
    const accessKey = new iam.CfnAccessKey(this, constructId, {
      userName: user.userName,
      serial: credentialSerial.valueAsNumber,
    });
    mintedKeys.push(accessKey);
    keyedUsers.push(user);
    return { id: accessKey.ref, secret: accessKey.attrSecretAccessKey };
  };

  /** `.env.example` keys this stack fills in, accumulated as each identity is created. */
  const envValues: Record<string, string> = {};
  /** Credentials whose destination is not a dotenv file. */
  const offDotenvCredentials: OffDotenvCredential[] = [];

  return {
    bucketName,
    userName,
    credentialSerial,
    mintedKeys,
    keyedUsers,
    mintAccessKey,
    envValues,
    offDotenvCredentials,
  };
}
