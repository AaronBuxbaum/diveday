import * as cdk from "aws-cdk-lib";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import { readEnvExample, renderCredentialsDocument } from "../credentials-document";
import type { InfraStack } from "../infra-stack";
import { SES_EVENT_TOPIC_NAME, SES_REGION } from "../stack-config";
import type { addBackups } from "./backups";
import type { addCdkDeployer } from "./cdk-deployer";
import type { addCostGuardrails } from "./cost-guardrails";
import type { addObservability } from "./observability";
import type { readPreamble } from "./preamble";
import type { addRegSuit } from "./reg-suit";
import type { addSesCredential } from "./ses-credential";
import { APP_SECRET_SEED_NAME, CREDENTIALS_SECRET_NAME } from "./shared";
import type { addSms } from "./sms";

export function addCredentialsSecret(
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
  const { envValues, offDotenvCredentials, smsDeliveryReceipts } = ctx;
  // 15. Stable root material for the app's three independent secrets.
  //
  // Secrets Manager can generate one random value in a CloudFormation
  // resource, not three. Keep one 64-character alphanumeric root in a
  // separate secret and derive the three 32-byte environment values with
  // HKDF in scripts/distribute-env.mjs. The derivation labels make the auth,
  // credential-sealing, and cron values independent while keeping creation
  // idempotent: a redeploy cannot silently invalidate Auth.js sessions,
  // stored WhatsApp credentials, or Vercel Cron authentication.
  //
  // The AWS-managed secrets-manager KMS key encrypts this at rest. A
  // customer-managed KMS key would add $1/month without improving the
  // single-account access boundary, so the explicit Deny for the inspection
  // identities remains the control that matters here.
  const appSecretSeed = new secretsmanager.Secret(this, "ApplicationSecretSeed", {
    secretName: APP_SECRET_SEED_NAME,
    description:
      "Stable root material from which scripts/distribute-env.mjs derives AUTH_SECRET and SECRET_ENCRYPTION_KEY. Never place this value in a deployed environment.",
    generateSecretString: {
      passwordLength: 64,
      excludePunctuation: true,
      requireEachIncludedType: true,
    },
    removalPolicy: cdk.RemovalPolicy.DESTROY,
  });

  // Its own secret rather than a derivation of the seed above: the cron
  // dispatcher Lambda (S19b) reads this and must not be able to read the seed.
  const cronSecret = new secretsmanager.Secret(this, "CronSecret", {
    secretName: "diveday/cron-secret",
    description:
      "Bearer token the cron dispatcher presents to /api/cron/*, and the app's CRON_SECRET. Read by the dispatcher Lambda only; delivered to Vercel through the credentials document.",
    generateSecretString: {
      passwordLength: 64,
      excludePunctuation: true,
      requireEachIncludedType: true,
    },
    removalPolicy: cdk.RemovalPolicy.DESTROY,
  });
  // 16. The credentials secret: one Secrets Manager secret holding a filled-in
  // `.env.example`.
  //
  // Every access key above is minted by CloudFormation and delivered here.
  // That is a reversal of the previous posture ("every IAM user mints its key
  // out of band so no secret lands in stack state"), and it is worth being
  // precise about why, because the old reasoning was half right:
  //
  //  - A `CfnAccessKey` secret is *not* readable from the template.
  //    `cloudformation:GetTemplate` returns the unresolved `Fn::GetAtt`, at
  //    both Original and Processed stages. What leaked it was putting it in a
  //    `CfnOutput` (S4), which `DescribeStacks` resolves. Outputs were the
  //    hole, not CfnAccessKey.
  //  - Minting by hand did not avoid the secret; it moved it into a terminal
  //    scrollback and a human's memory, once, unrecoverably. Lose it and the
  //    only recovery is minting another key and re-pasting it everywhere.
  //  - CloudFormation-owned keys can be rotated by deploying (`Serial`), which
  //    is the only reason rotation stops being a thing nobody does.
  //
  // The trade taken in exchange: removing a key's construct from this stack
  // *deletes the key*, breaking anything still holding it, where a hand-minted
  // key would have survived untouched. That is the correct default -- a
  // credential this file no longer describes should stop working -- but it is a
  // sharp edge and it is why S16's checklist carries a rotation entry.
  //
  // One secret, not eight. Secrets Manager bills $0.40 per secret per month
  // and has no free tier at all, so eight would be $3.20 of fixed monthly
  // cost. Be honest that this argument got weaker twice: against the
  // $5 budget this was written for, $3.20 was most of the cap and would have
  // fired the 50% and 80% notifications every month on cost that never
  // changes; against today's $90 cap and $18.55 floor it is under 4% of one
  // and 7% of the other, which is affordable rather than disqualifying. One
  // secret is still the right call, but now on the
  // simpler ground that eight hand-off documents for one operator to read is
  // worse ergonomics, not because the money forbids it. The cost is granularity:
  // whoever can read this reads all of it, and there is no per-credential read
  // scope. On a single-operator account that distinction is theoretical - the
  // same person holds account admin either way.
  //
  // **Exactly one additional principal is granted read** -- GitHubActionsCdkDeployRole
  // (S18), scoped to this secret's own ARN and nothing else -- and it is worth
  // being exact about what that does and does not buy.
  //
  // It bounds the read-only MCP users (S6) completely: they carry an explicit
  // Deny, and a Deny beats any Allow.
  //
  // It does *not* bound the deployer (S5), and saying otherwise would be the
  // same species of false comfort this whole change exists to remove. The
  // deployer can assume `cdk-<qualifier>-deploy-role`, and a plain
  // `cdk bootstrap` - which is what `pnpm infra:bootstrap` runs - leaves the
  // CloudFormation execution role at AdministratorAccess, because
  // `--cloudformation-execution-policies` defaults to empty and the bootstrap
  // template's own default applies. A holder of the deployer key can therefore
  // deploy a one-resource stack that reads this secret. Withholding
  // `grantRead` costs them a step, not the capability. What would actually
  // bound it is bootstrapping with scoped execution policies - a manual
  // action, and named as one in S17.
  //
  // That reach is why the deployer's own key is the one credential in the
  // document marked workstation-only: it is the key that yields all the
  // others, so the fewer places it sits, the better.
  //
  // The account owner reads the secret with their administrator profile, or in
  // the console. It is also a hand-off point for CI: once a human has approved
  // the infra-deploy GitHub Environment (S18), `pnpm infra:deploy` reads this
  // same secret with the OIDC-assumed deploy role to run the post-deploy wizard
  // non-interactively (ADR 20260811-ci-deploy-full-wizard) -- a narrower reach
  // than the deployer's own already has, and one the resource-scoped Allow below
  // cannot widen past this one secret.
  // Built from the name rather than read off the construct: the topic is in
  // the email stack, in another region, and an ARN assembled from two
  // constants is a cheaper joint than a cross-region reference -- which would
  // have shuttled it through an SSM parameter and made these two stacks
  // deploy in a fixed order.
  envValues.SES_SNS_TOPIC_ARN = this.formatArn({
    service: "sns",
    region: SES_REGION,
    resource: SES_EVENT_TOPIC_NAME,
  });
  envValues.SMS_SNS_TOPIC_ARN = smsDeliveryReceipts.topicArn;
  // The generated seed is resolved by CloudFormation into this hand-off
  // document. It never appears in a stack output, and the distribution
  // helper consumes it locally before making target-specific dotenv files.
  envValues.APP_SECRET_SEED = appSecretSeed.secretValue.unsafeUnwrap();
  // The cron bearer token has its own secret (S19b), so the dispatcher Lambda
  // never holds the seed the session and credential-sealing keys come from.
  envValues.CRON_SECRET = cronSecret.secretValue.unsafeUnwrap();

  // Not assigned: nothing else in the stack references it. Read access is
  // granted to no principal (see above), and the output below names the secret
  // from the constant rather than from `Secret.secretName` -- which, without
  // the `parseOwnedSecretName` feature flag, renders as "split the ARN on '-'
  // and take the first piece" and is only correct while the name has no hyphen.
  const credentialsSecret = new secretsmanager.Secret(this, "CredentialsEnvDocument", {
    secretName: CREDENTIALS_SECRET_NAME,
    description:
      "Filled-in application .env.example plus named-profile credentials and the seed used locally to derive the three app secrets. pnpm infra:deploy automatically writes .env.local, .env.vercel, and .env.github; the deployer key stays only in its workstation profile block.",
    // The IAM keys are the system of record; this is a copy of them for a
    // human. Once the stack is gone the users and their keys are gone too, so
    // retaining the document would leave a file of dead credentials that still
    // looks live. CloudFormation deletes secrets with ForceDeleteWithoutRecovery,
    // so there is also no 7-30 day window blocking a redeploy of the same name.
    removalPolicy: cdk.RemovalPolicy.DESTROY,
    // Not `secretObjectValue`: that renders a flat JSON object, and the
    // destination format here is dotenv. The string carries CloudFormation
    // tokens (`Fn::GetAtt` on each access key), which is what `unsafePlainText`
    // is for - it is the escape hatch for a value assembled from references,
    // and CDK resolves the tokens into an `Fn::Join` at synth. No plaintext
    // credential exists anywhere in this repo or in the template.
    secretStringValue: cdk.SecretValue.unsafePlainText(
      renderCredentialsDocument({
        template: readEnvExample(),
        values: envValues,
        secretName: CREDENTIALS_SECRET_NAME,
        offDotenv: offDotenvCredentials,
      }),
    ),
  });

  new cdk.CfnOutput(this, "CredentialsSecretName", {
    value: CREDENTIALS_SECRET_NAME,
    description:
      "Secrets Manager secret holding filled-in application env and named workstation profiles. Read access is granted to no principal other than GitHubActionsCdkDeployRole (S18, scoped to this secret's own ARN); everyone else uses an administrator profile.",
  });

  return { credentialsSecret, cronSecret };
}
