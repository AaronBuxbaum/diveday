import * as cdk from "aws-cdk-lib";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import type * as s3 from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";
import type { ManualAction } from "./manual-actions";
import { addAddressLookup } from "./stack/address-lookup";
import { addAuditTrail } from "./stack/audit-trail";
import { addBackupWatch } from "./stack/backup-watch";
import { addBackups } from "./stack/backups";
import { addCdkDeployer } from "./stack/cdk-deployer";
import { addClusterDump } from "./stack/cluster-dump";
import { addCostGuardrails } from "./stack/cost-guardrails";
import { addCredentialsSecret } from "./stack/credentials-secret";
import { addGithubCi } from "./stack/github-ci";
import { addManualActions } from "./stack/manual-actions";
import { addObservability } from "./stack/observability";
import { addPlatformHealth } from "./stack/platform-health";
import { readPreamble } from "./stack/preamble";
import { addRegSuit } from "./stack/reg-suit";
import { addRetireAccessKeys } from "./stack/retire-access-keys";
import { addSesCredential } from "./stack/ses-credential";
import { PUBLIC_MEDIA_PREFIXES } from "./stack/shared";
import { addSms } from "./stack/sms";
import { addVisualPruner } from "./stack/visual-pruner";

export { eventBridgeCron } from "./stack/shared";

export class InfraStack extends cdk.Stack {
  /**
   * Every step a human still has to perform, in one uniform shape.
   * `infra/lib/manual-actions.test.ts` renders this to
   * docs/engineering/manual-actions.md and asserts the committed file matches.
   */
  readonly manualActions: readonly ManualAction[];

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);
    const c0 = readPreamble.call(this);
    const c1 = { ...c0, ...addRegSuit.call(this, c0) };
    const c2 = { ...c1, ...addCdkDeployer.call(this, c1) };
    const c3 = { ...c2, ...addCostGuardrails.call(this, c2) };
    const c4 = { ...c3, ...addSesCredential.call(this, c3) };
    const c5 = { ...c4, ...addSms.call(this, c4) };
    const c6 = { ...c5, ...addBackups.call(this, c5) };
    addAddressLookup.call(this, c6);
    const c7 = { ...c6, ...addObservability.call(this, c6) };
    addPlatformHealth.call(this, c7);
    addRetireAccessKeys.call(this, c7);
    const c8 = { ...c7, ...addCredentialsSecret.call(this, c7) };
    const manual = addManualActions.call(this, c8);
    this.manualActions = manual.manualActions;
    const c9 = { ...c8, ...manual };
    const c10 = { ...c9, ...addGithubCi.call(this, c9) };
    addBackupWatch.call(this, c10);
    addClusterDump.call(this, c10);
    addVisualPruner.call(this, c10);
    addAuditTrail.call(this, c10);
  }

  /**
   * The alternate domain name the media distribution answers on, or `undefined`
   * for the `d111111abcdef8.cloudfront.net` one AWS assigns.
   *
   * Why, at length: `docs/engineering/code-notes/infra-lib-infra-stack.md`, "domainName".
   */
  mediaDomainFromContext(): string | undefined {
    const domainName = String(this.node.tryGetContext("mediaDomainName") ?? "").trim();
    const certificateArn = String(this.node.tryGetContext("mediaCertificateArn") ?? "").trim();
    if (!domainName && !certificateArn) return undefined;
    if (!domainName || !certificateArn) {
      throw new Error(
        "mediaDomainName and mediaCertificateArn go together: a CloudFront alias needs a " +
          "certificate covering it, and a certificate with no alias is billed for nothing. " +
          "Set both in cdk.json, or neither. See manual action media-domain-name.",
      );
    }
    // The trailing `[a-z]{2,}` is not decoration: without it every label of
    // `169.254.169.254` matches, and that value would reach next.config.ts's
    // `remotePatterns` as `{ hostname: "169.254.169.254", pathname: "/**" }` --
    // making the link-local metadata address allowlisted by *our* layer, with
    // only Next's own private-IP guard left between it and
    // `/_next/image?url=...`. Nobody can reach that state without an ACM
    // certificate (which cannot be issued for an IP) and a committed cdk.json
    // edit, so this refuses a misconfiguration rather than an attack. It is
    // still ours to refuse rather than somebody else's to catch.
    if (
      !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/.test(
        domainName,
      )
    ) {
      throw new Error(
        `mediaDomainName ${JSON.stringify(domainName)} is not a hostname. It is interpolated ` +
          "into MEDIA_PUBLIC_URL_BASE, which src/lib/platform/blob-host.ts turns into an origin " +
          "allowlist, next.config.ts turns into an image-optimizer allowlist, and " +
          "src/features/platform/content-security-policy.ts turns into an img-src source.",
      );
    }
    return domainName;
  }

  /**
   * The media read path (S11b), built only on an account CloudFront has
   * verified -- see the `cloudfrontVerified` note at the call site.
   */
  buildMediaDistribution(
    mediaBucket: s3.IBucket,
    domainName: string | undefined,
  ): cloudfront.Distribution {
    const mediaOrigin = origins.S3BucketOrigin.withOriginAccessControl(mediaBucket);
    // **The app's own security headers do not reach here.**
    // `src/features/platform/security-headers.ts` is a Next `headers()` rule, so it applies to
    // responses Next serves and to nothing CloudFront serves. This was the
    // AWS-managed `CORS_ALLOW_ALL_ORIGINS` policy alone, which adds
    // `Access-Control-Allow-Origin: *` and no `nosniff` at all.
    //
    // Not exploitable today, and the reason is worth stating so nobody relaxes
    // it by accident: every object under the six public prefixes goes through
    // `storeImage` -> `processImage` (src/lib/platform/storage/index.ts), which refuses
    // anything outside `ALLOWED_IMAGE_CONTENT_TYPES`, re-encodes to JPEG and
    // forces a `.jpg` name, so no attacker-controlled HTML or SVG can be stored
    // where the CDN can serve it. A PDF only ever lands under `import-*` or
    // `medical-clearances/`, which have no behaviour here.
    //
    // What changes is the *consequence* of that ever slipping. On the
    // AWS-assigned `*.cloudfront.net` domain the media host is a different
    // **site** -- cloudfront.net is on the Public Suffix List -- so script
    // executing there could touch nothing of DiveDay's. On `media.dive.day` it
    // is the same registrable domain: it could set cookies on `.dive.day`, and
    // it is same-site for any `SameSite=Lax` or `Sec-Fetch-Site` reasoning
    // anywhere in the app. `nosniff` keeps a mislabelled object from being
    // rendered as a document, and the `sandbox` policy keeps a document that
    // does get rendered from running anything. Both are inert for an `<img>`,
    // which is the only way these objects are meant to be read.
    const publicMediaHeaders = new cloudfront.ResponseHeadersPolicy(this, "MediaResponseHeaders", {
      comment: "DiveDay media -- allow-all CORS, plus the headers Next cannot reach",
      corsBehavior: {
        // The managed policy this replaces, spelled out: media is read from
        // pages and canvases that are not this origin.
        accessControlAllowOrigins: ["*"],
        accessControlAllowHeaders: ["*"],
        accessControlAllowMethods: ["GET", "HEAD", "OPTIONS"],
        accessControlAllowCredentials: false,
        originOverride: true,
      },
      securityHeadersBehavior: {
        contentTypeOptions: { override: true },
        // CloudFront refuses `Content-Security-Policy` as a custom header --
        // it is one of the headers only `securityHeadersBehavior` may set, and
        // the stack fails to deploy with `InvalidRequest` otherwise. A policy
        // string is a directive list, and a list of one is a policy: `sandbox`
        // alone is the whole directive here.
        contentSecurityPolicy: { contentSecurityPolicy: "sandbox", override: true },
      },
    });
    const publicMediaBehavior: cloudfront.BehaviorOptions = {
      origin: mediaOrigin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
      cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      responseHeadersPolicy: publicMediaHeaders,
      compress: true,
    };
    const mediaDistribution = new cloudfront.Distribution(this, "MediaDistribution", {
      comment: "DiveDay media (AWS-8) -- public prefixes only",
      // An origin that does not exist, on a reserved TLD that can never resolve.
      // Every request not matching one of the behaviours below lands here,
      // so it never reaches the bucket -- `import-waivers/` and
      // `import-receipts/` have no route out of it at all. The viewer gets a
      // gateway error rather than a tidy 403, which is the trade for keeping
      // this a configuration rather than a CloudFront Function to maintain: the
      // property being bought is that the object is not served, and nobody
      // legitimate ever lands here.
      defaultBehavior: {
        origin: new origins.HttpOrigin("diveday-media-no-public-default.invalid", {
          customHeaders: { "x-diveday-blocked": "1" },
        }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      },
      additionalBehaviors: Object.fromEntries(
        PUBLIC_MEDIA_PREFIXES.map((prefix) => [`${prefix}/*`, publicMediaBehavior]),
      ),
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      enableLogging: false,
      // Absent, this is the AWS-assigned `*.cloudfront.net` domain and nothing
      // below applies. An alias costs nothing -- CloudFront does not bill for
      // alternate domain names and an ACM certificate used by CloudFront is
      // free -- so what it buys is the only question, and the answer is at the
      // MEDIA_PUBLIC_URL_BASE assignment in S11: a URL that outlives this
      // distribution. See `mediaDomainFromContext`.
      ...(domainName
        ? {
            domainNames: [domainName],
            certificate: acm.Certificate.fromCertificateArn(
              this,
              "MediaCertificate",
              String(this.node.tryGetContext("mediaCertificateArn")).trim(),
            ),
            // Explicit rather than inherited: CDK's default moves between
            // versions, and this is a viewer-facing TLS floor rather than an
            // implementation detail. 2021 drops TLS 1.0 and 1.1 entirely.
            minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
          }
        : {}),
    });

    new cdk.CfnOutput(this, "MediaDistributionDomain", {
      value: mediaDistribution.distributionDomainName,
      description:
        "CloudFront domain serving the seven public media prefixes (arrival, courses, dive-sites, recap, shop-heroes, shop-logos, staff-profiles). Any other path reaches no origin, so import-*, medical-clearances and private-person-photos are never served -- see AWS-8 in docs/architecture/aws-migration-dossier.md. This is also the CNAME target when mediaDomainName is set: the alias answers, this value is what it points at.",
    });
    return mediaDistribution;
  }
}
