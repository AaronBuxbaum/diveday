import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as destinations from "aws-cdk-lib/aws-logs-destinations";
import * as sns from "aws-cdk-lib/aws-sns";
import * as cr from "aws-cdk-lib/custom-resources";
import * as esbuild from "esbuild";
import type { InfraStack } from "../infra-stack";
import { UNDELIVERED } from "../observability";
import type { addCdkDeployer } from "./cdk-deployer";
import type { addCostGuardrails } from "./cost-guardrails";
import type { readPreamble } from "./preamble";
import type { addRegSuit } from "./reg-suit";
import type { addSesCredential } from "./ses-credential";
import { NODEJS_RUNTIME } from "./shared";
import { subscribeWebhook } from "./webhook-topic";

export function addSms(
  this: InfraStack,
  ctx: ReturnType<typeof readPreamble> &
    ReturnType<typeof addRegSuit> &
    ReturnType<typeof addCdkDeployer> &
    ReturnType<typeof addCostGuardrails> &
    ReturnType<typeof addSesCredential>,
) {
  const { envValues, mintAccessKey, webhookHost } = ctx;
  // 9. SNS direct-to-phone SMS sending - see ADR 20260802-sns-sms-adapter.
  // This is a distinct SNS use from the email stack's SesEmailEventNotifications
  // (that topic carries *inbound* SES event notifications the app subscribes
  // to; this IAM user only ever calls sns:Publish outbound, no topic involved).
  // A least-privilege IAM user, scoped to publishing only - never full SNS
  // access, and never able to create/manage topics or subscriptions.
  const snsSmsSenderUser = new iam.User(this, "SnsSmsSenderUser", {
    userName: "diveday-sns-sms-sender",
  });
  snsSmsSenderUser.addToPrincipalPolicy(
    new iam.PolicyStatement({
      actions: ["sns:Publish"],
      // A direct-to-phone-number Publish (no TopicArn) has no ARN to scope
      // to - AWS requires "*" for this call shape. The action list is the
      // actual boundary: this user can publish and nothing else (no
      // topic/subscription management, no read access to any topic).
      resources: ["*"],
    }),
  );

  const snsSmsSenderKey = mintAccessKey("SnsSmsSenderUserAccessKey", snsSmsSenderUser);
  envValues.SNS_AWS_REGION = this.region;
  envValues.SNS_AWS_ACCESS_KEY_ID = snsSmsSenderKey.id;
  envValues.SNS_AWS_SECRET_ACCESS_KEY = snsSmsSenderKey.secret;

  // 10. SMS delivery receipts - see ADR 20260802-sms-delivery-receipts.
  //
  // The awkward part, and the reason this is a pipeline rather than a topic
  // subscription: **SNS has no delivery webhook for a direct-to-phone
  // `Publish`.** Email gets one from SES, WhatsApp gets one from Meta, but an
  // SMS receipt is written to CloudWatch Logs and nowhere else. A CloudWatch
  // subscription filter can only target Lambda, Kinesis, or Firehose - not
  // SNS - so reaching the app takes a forwarder.
  //
  // Logs -> filter -> Lambda -> SNS topic -> /api/webhooks/sms. The extra SNS hop
  // buys the thing that makes it worth having: the receipt arrives over the
  // same signed SNS envelope the SES webhook already verifies, so the app
  // needs no new authentication path for a third provider.
  const smsDeliveryReceipts = new sns.Topic(this, "SmsDeliveryReceipts", {
    topicName: "diveday-sms-delivery-receipts",
  });

  const textsUndelivered = subscribeWebhook(this, smsDeliveryReceipts, {
    url: `${webhookHost}/api/webhooks/sms`,
    undelivered: UNDELIVERED.texts,
  });

  // Replies to DiveDay's texting number ride the same topic (ADR
  // 20261007-sms-stop-and-help). AWS End User Messaging answers HELP and STOP
  // itself from the keyword replies set on the number, and forwards every
  // inbound text here so /api/webhooks/sms can keep the app's own stop list.
  // The number is requested and registered by hand (manual action
  // sns-sms-account-limits), so this stack supplies only the role the number's
  // two-way setting names.
  const smsTwoWayRole = new iam.Role(this, "SmsTwoWayRole", {
    roleName: "diveday-sms-two-way",
    assumedBy: new iam.ServicePrincipal("sms-voice.amazonaws.com").withConditions({
      StringEquals: { "aws:SourceAccount": this.account },
      ArnLike: {
        "aws:SourceArn": `arn:${this.partition}:sms-voice:${this.region}:${this.account}:phone-number/*`,
      },
    }),
    description: "Lets AWS End User Messaging forward texts sent to DiveDay's number.",
  });
  smsDeliveryReceipts.grantPublish(smsTwoWayRole);

  // SNS assumes this to write delivery receipts.
  const smsDeliveryStatusRole = new iam.Role(this, "SnsSmsDeliveryStatusRole", {
    roleName: "diveday-sns-sms-delivery-status",
    assumedBy: new iam.ServicePrincipal("sns.amazonaws.com"),
    description: "Lets SNS write SMS delivery receipts to CloudWatch Logs.",
  });
  smsDeliveryStatusRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      actions: [
        "logs:CreateLogGroup",
        "logs:CreateLogStream",
        "logs:PutLogEvents",
        "logs:PutMetricFilter",
        "logs:PutRetentionPolicy",
      ],
      resources: ["*"],
    }),
  );

  // SNS writes to these exact names, and creates them itself on first send if
  // they are absent. They are declared here so retention is bounded rather
  // than "never expire" - these records name a diver's phone number, so
  // keeping them forever is a liability, and the app has already copied the
  // outcome it needs onto the delivery row.
  const smsLogGroupPrefix = `sns/${this.region}/${this.account}/DirectPublishToPhoneNumber`;
  const smsSuccessLogs = new logs.LogGroup(this, "SnsSmsDeliveryLogs", {
    logGroupName: smsLogGroupPrefix,
    retention: logs.RetentionDays.TWO_WEEKS,
    removalPolicy: cdk.RemovalPolicy.DESTROY,
  });
  const smsFailureLogs = new logs.LogGroup(this, "SnsSmsDeliveryFailureLogs", {
    logGroupName: `${smsLogGroupPrefix}/Failure`,
    retention: logs.RetentionDays.TWO_WEEKS,
    removalPolicy: cdk.RemovalPolicy.DESTROY,
  });

  // Republishes each receipt verbatim so the app parses the same bytes
  // CloudWatch wrote. Inline rather than a bundled asset: it is a dozen lines
  // with no dependencies beyond the SDK the runtime already ships, and a
  // build step for that would be more moving parts than the function.
  // Explicit, because a Lambda that creates its own log group creates it with
  // no retention and it grows forever. Every other group in the account is
  // bounded; these were the three that were not.
  //
  // Not `/aws/lambda/diveday-sms-receipt-forwarder`. That is the name Lambda
  // gives the group it creates on a function's first invocation, and this
  // function had already run before the stack declared a group for it -- so
  // the first deploy carrying this resource failed change-set validation
  // with "already exists" (2026-09-02). A name Lambda would never pick
  // cannot collide with one it already made, and `logGroup` on the function
  // below points its logging config here regardless of the name. The
  // auto-created group is orphaned rather than adopted: delete it once
  // (docs/engineering/sms-delivery-receipts-runbook.md), and nothing
  // writes to it again.
  const smsReceiptForwarderLogs = new logs.LogGroup(this, "SmsReceiptForwarderLogs", {
    logGroupName: "/diveday/lambda/sms-receipt-forwarder",
    retention: logs.RetentionDays.ONE_MONTH,
    removalPolicy: cdk.RemovalPolicy.DESTROY,
  });

  const smsReceiptForwarder = new lambda.Function(this, "SmsReceiptForwarder", {
    functionName: "diveday-sms-receipt-forwarder",
    runtime: NODEJS_RUNTIME,
    handler: "index.handler",
    timeout: cdk.Duration.seconds(30),
    logGroup: smsReceiptForwarderLogs,
    environment: { TOPIC_ARN: smsDeliveryReceipts.topicArn },
    code: lambda.Code.fromInline(`
const { gunzipSync } = require("node:zlib");
const { SNSClient, PublishCommand } = require("@aws-sdk/client-sns");
const sns = new SNSClient({});

exports.handler = async (event) => {
  const payload = JSON.parse(gunzipSync(Buffer.from(event.awslogs.data, "base64")).toString("utf8"));
  // CONTROL_MESSAGE is CloudWatch checking the destination is reachable.
  if (payload.messageType !== "DATA_MESSAGE") return;
  for (const logEvent of payload.logEvents ?? []) {
    await sns.send(new PublishCommand({ TopicArn: process.env.TOPIC_ARN, Message: logEvent.message }));
  }
};
`),
  });
  smsDeliveryReceipts.grantPublish(smsReceiptForwarder);

  for (const [id, group] of [
    ["SnsSmsDeliveryLogsToTopic", smsSuccessLogs],
    ["SnsSmsDeliveryFailureLogsToTopic", smsFailureLogs],
  ] as const) {
    new logs.SubscriptionFilter(this, id, {
      logGroup: group,
      destination: new destinations.LambdaDestination(smsReceiptForwarder),
      // Every record, unfiltered: the app decides what it models, and a
      // filter pattern here would silently drop receipt shapes AWS adds later.
      filterPattern: logs.FilterPattern.allEvents(),
    });
  }

  new cdk.CfnOutput(this, "SmsDeliveryReceiptsTopicArn", {
    value: smsDeliveryReceipts.topicArn,
    description: `SNS topic carrying SMS delivery receipts and replies to the texting number. ${webhookHost}/api/webhooks/sms is subscribed by this stack; set this ARN as SMS_SNS_TOPIC_ARN in the app.`,
  });

  new cdk.CfnOutput(this, "SmsTwoWayRoleArn", {
    value: smsTwoWayRole.roleArn,
    description:
      "The role the texting number's two-way setting names, alongside SmsDeliveryReceiptsTopicArn (manual action sns-sms-account-limits).",
  });

  // Switch delivery-status logging on. There is no native resource for this:
  // `AWS::SNS::Topic.DeliveryStatusLogging` covers only the http/sqs/lambda/
  // firehose/application protocols and is scoped to a topic, whereas a
  // direct-to-phone `Publish` uses no topic and is configured by the
  // account-level `SetSMSAttributes` API.
  //
  // No native resource is not the same as not expressible, though, and this
  // is exactly what `AwsCustomResource` is for. Leaving it as a runbook step
  // would make the one thing nothing else can detect - every downstream hop
  // sits idle and healthy-looking without it - also the one thing a human has
  // to remember. `SetSMSAttributes` merges the attributes it is given rather
  // than replacing the set, so this touches neither the spend limit nor the
  // default SMS type.
  const smsDeliveryStatusAttributes = new cr.AwsCustomResource(
    this,
    "SnsSmsDeliveryStatusAttributes",
    {
      // Deploy-time output nobody reads, in a group that would otherwise
      // never expire. A month is more than enough to diagnose a deploy.
      logGroup: new logs.LogGroup(this, "SnsSmsDeliveryStatusAttributesLogs", {
        logGroupName: "/aws/lambda/diveday-sns-sms-delivery-status-attributes",
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      onCreate: {
        service: "SNS",
        action: "setSMSAttributes",
        parameters: {
          attributes: {
            DeliveryStatusIAMRole: smsDeliveryStatusRole.roleArn,
            // Every send is logged. Set to "0" to record only failures, which
            // is the cheaper posture if volume ever makes the CloudWatch line
            // per message worth counting.
            DeliveryStatusSuccessSamplingRate: "100",
          },
        },
        physicalResourceId: cr.PhysicalResourceId.of("sns-sms-delivery-status"),
      },
      // Same call on update, so changing the role or the sampling rate is a
      // stack deploy rather than a second thing to remember.
      onUpdate: {
        service: "SNS",
        action: "setSMSAttributes",
        parameters: {
          attributes: {
            DeliveryStatusIAMRole: smsDeliveryStatusRole.roleArn,
            DeliveryStatusSuccessSamplingRate: "100",
          },
        },
        physicalResourceId: cr.PhysicalResourceId.of("sns-sms-delivery-status"),
      },
      // Cleared on delete: the role goes with the stack, and an account left
      // pointing at a deleted role logs nothing while looking configured.
      onDelete: {
        service: "SNS",
        action: "setSMSAttributes",
        parameters: { attributes: { DeliveryStatusIAMRole: "" } },
      },
      policy: cr.AwsCustomResourcePolicy.fromStatements([
        // SetSMSAttributes takes no resource ARN - it is account-level state.
        new iam.PolicyStatement({ actions: ["sns:SetSMSAttributes"], resources: ["*"] }),
        // Handing SNS a role to assume is a PassRole, scoped to that one role.
        new iam.PolicyStatement({
          actions: ["iam:PassRole"],
          resources: [smsDeliveryStatusRole.roleArn],
        }),
      ]),
      installLatestAwsSdk: false,
    },
  );
  // The attributes name the role, so it has to exist first.
  smsDeliveryStatusAttributes.node.addDependency(smsDeliveryStatusRole);

  // The account's SMS spend limit and country rules, set by the stack rather
  // than by hand. See sms-account-guard-handler.ts for why this is a Lambda
  // and not `AWS::SMSVOICE::ProtectConfiguration`.
  //
  // **The spend limit can only go as high as the AWS Support case granted**
  // ($50 a month in us-east-1, October 2026). Raise the quota first, then this
  // number; setting it higher fails the deploy with a plain AWS error.
  //
  // Texts go to the United States only: the toll-free number cannot send
  // anywhere else (ADR 20261007-sms-stop-and-help), and a country DiveDay does
  // not serve is a sending loop or a stolen key running up international rates.
  // To serve another country, add its code here after reading that country's
  // carrier rules. The configuration is the account default, which is the one
  // that also governs SNS.
  const bundleLambdaHandler = (entryPath: string): string => {
    const result = esbuild.buildSync({
      entryPoints: [entryPath],
      write: false,
      bundle: true,
      target: "node26",
      format: "cjs",
      platform: "node",
      external: ["@aws-sdk/*"],
    });
    return result.outputFiles[0].text;
  };

  const smsMonthlySpendLimitUsd = 50;
  const smsAllowedCountries = ["US"];
  const smsAccountGuard = new lambda.Function(this, "SmsAccountGuard", {
    functionName: "diveday-sms-account-guard",
    runtime: NODEJS_RUNTIME,
    handler: "index.handler",
    timeout: cdk.Duration.minutes(5),
    logGroup: new logs.LogGroup(this, "SmsAccountGuardLogs", {
      logGroupName: "/aws/lambda/diveday-sms-account-guard",
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    }),
    code: lambda.Code.fromInline(
      bundleLambdaHandler(path.join(__dirname, "..", "sms-account-guard-handler.ts")),
    ),
  });
  smsAccountGuard.addToRolePolicy(
    new iam.PolicyStatement({
      sid: "SetSmsSpendLimitAndCountryRules",
      // Account-level settings and a protect configuration this function
      // creates itself: none has an ARN to scope to before it exists.
      actions: [
        "sms-voice:SetTextMessageSpendLimitOverride",
        "sms-voice:CreateProtectConfiguration",
        "sms-voice:GetProtectConfigurationCountryRuleSet",
        "sms-voice:UpdateProtectConfigurationCountryRuleSet",
        "sms-voice:SetAccountDefaultProtectConfiguration",
        "sms-voice:DeleteAccountDefaultProtectConfiguration",
        "sms-voice:DeleteProtectConfiguration",
      ],
      resources: ["*"],
    }),
  );
  new cdk.CustomResource(this, "SmsAccountGuardSettings", {
    serviceToken: new cr.Provider(this, "SmsAccountGuardProvider", {
      onEventHandler: smsAccountGuard,
      logGroup: new logs.LogGroup(this, "SmsAccountGuardProviderLogs", {
        logGroupName: "/aws/lambda/diveday-sms-account-guard-provider",
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    }).serviceToken,
    properties: {
      MonthlySpendLimitUsd: String(smsMonthlySpendLimitUsd),
      AllowedSmsCountries: smsAllowedCountries,
    },
  });

  return {
    bundleLambdaHandler,
    smsAllowedCountries,
    smsDeliveryReceipts,
    smsMonthlySpendLimitUsd,
    textsUndelivered,
  };
}
