import * as iam from "aws-cdk-lib/aws-iam";
import type { InfraStack } from "../infra-stack";
import {
  inboundMailBucketNameFrom,
  SES_CONFIGURATION_SET_NAME,
  SES_INBOUND_OBJECT_PREFIX,
  SES_INBOUND_TOPIC_NAME,
  SES_REGION,
  sesEmailDomainFrom,
} from "../stack-config";
import type { addCdkDeployer } from "./cdk-deployer";
import type { addCostGuardrails } from "./cost-guardrails";
import type { readPreamble } from "./preamble";
import type { addRegSuit } from "./reg-suit";
import { SES_SENDER_USER_NAME } from "./shared";

export function addSesCredential(
  this: InfraStack,
  ctx: ReturnType<typeof readPreamble> &
    ReturnType<typeof addRegSuit> &
    ReturnType<typeof addCdkDeployer> &
    ReturnType<typeof addCostGuardrails>,
) {
  const { envValues, mintAccessKey } = ctx;
  // 8. The app's SES credential. Everything else about SES -- the verified
  // identity, the configuration set and its event destination, the SNS topic
  // the events arrive on, and the two reputation alarms -- moved to its own
  // stack in its own region on 2026-09-03 (infra/lib/email-stack.ts, ADR
  // 20260910-one-region-in-us-east-2). The SES sandbox is per region and
  // CloudFormation is regional, so mail that can move on its own means a
  // second stack -- and it has, to SES_REGION (ADR 20260924-one-region-in-us-east-1).
  //
  // The sender stays here, and it is not an oversight: IAM is global, its
  // access key belongs in the one credentials document this stack renders
  // (S16), and keeping it out of the email stack is what lets the two share
  // no synth-time reference at all. The policy below is therefore written
  // against ARNs built from `stack-config.ts`'s constants rather than from
  // the constructs that create them -- the one place a name typed twice
  // would matter, which is why neither name is typed twice.
  //
  // A deploy of this stack alone drops the old region's identity, topic and
  // alarms; a deploy of both moves the mail. They can go in either order:
  // sends fail with `MessageRejected` in the window where the credential
  // names a region whose identity does not exist yet, and recover with no
  // intervention once it does.
  const sesEmailDomain = sesEmailDomainFrom(this);

  const sesSenderUser = new iam.User(this, "SesSenderUser", {
    userName: SES_SENDER_USER_NAME,
  });

  // A send is authorized against **every** SES resource it touches, and the
  // configuration set is attached to the identity -- so it is on every send,
  // whether or not the app names it. `EmailIdentity.grantSendEmail`, which
  // this replaced when the identity moved, only ever adds the identity ARN,
  // which leaves the config set unauthorized and every send answering 403
  // `AccessDeniedException` on `configuration-set/diveday-transactional-email`
  // -- including sends to the mailbox simulator, which is how this was found.
  // Both ARNs, or neither works.
  sesSenderUser.addToPrincipalPolicy(
    new iam.PolicyStatement({
      actions: ["ses:SendEmail", "ses:SendRawEmail"],
      resources: [
        this.formatArn({
          service: "ses",
          region: SES_REGION,
          resource: "identity",
          resourceName: sesEmailDomain,
        }),
        this.formatArn({
          service: "ses",
          region: SES_REGION,
          resource: "configuration-set",
          resourceName: SES_CONFIGURATION_SET_NAME,
        }),
      ],
    }),
  );

  const sesSenderKey = mintAccessKey("SesSenderUserAccessKey", sesSenderUser);
  // Named, not `this.region`, for the same reason PLACES_AWS_REGION is (S12):
  // the region an AWS credential calls is a decision when the service is set
  // up in exactly one of them. The SDK builds `email.<region>.amazonaws.com`
  // out of this string, and the identity exists in one region only.
  envValues.SES_AWS_REGION = SES_REGION;
  envValues.SES_AWS_ACCESS_KEY_ID = sesSenderKey.id;
  envValues.SES_AWS_SECRET_ACCESS_KEY = sesSenderKey.secret;

  // 8b. Mail divers send back (ADR 20260907-two-way-inbox) is the email
  // stack's, not this one's: SES receives only for an identity verified in
  // the **receiving** region, so the rule set has to sit beside the identity
  // (ADR 20260910-one-region-in-us-east-2). What stays here is the half that is
  // global or belongs in the credentials document.
  //
  // The sender reads what SES received: one user, one more grant, no fourth
  // credential to rotate. Read only, this bucket only. Scoped by an ARN built
  // from the name rather than by `grantRead` on the construct -- the bucket
  // is in another stack, and an S3 ARN carries no region, so the two
  // constants are the whole joint.
  const inboundMailBucketArn = this.formatArn({
    service: "s3",
    region: "",
    account: "",
    resource: inboundMailBucketNameFrom(this),
  });
  // `/mail/*`, not `/*`: the receipt rule writes under one prefix
  // (objectKeyPrefix in the email stack), and this credential is the one
  // shipped to Vercel as SES_AWS_ACCESS_KEY_ID. Scoping to the prefix costs
  // nothing and means a leaked app credential cannot read whatever a future
  // writer puts elsewhere in a bucket full of divers' own words.
  sesSenderUser.addToPrincipalPolicy(
    new iam.PolicyStatement({
      actions: ["s3:GetObject"],
      resources: [`${inboundMailBucketArn}/${SES_INBOUND_OBJECT_PREFIX}*`],
    }),
  );
  sesSenderUser.addToPrincipalPolicy(
    new iam.PolicyStatement({
      actions: ["s3:ListBucket", "s3:GetBucketLocation"],
      resources: [inboundMailBucketArn],
    }),
  );
  envValues.EMAIL_INBOUND_SNS_TOPIC_ARN = this.formatArn({
    service: "sns",
    region: SES_REGION,
    resource: SES_INBOUND_TOPIC_NAME,
  });
  envValues.EMAIL_INBOUND_S3_BUCKET = inboundMailBucketNameFrom(this);

  return { sesEmailDomain };
}
