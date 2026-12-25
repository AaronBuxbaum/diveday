import { readFileSync } from "node:fs";
import path from "node:path";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { text } from "../../src/test/narrow";
import { InfraStack } from "./infra-stack";

const grant = z.looseObject({
  Sid: z.string().optional(),
  Action: z.union([z.string(), z.array(z.string())]),
  Resource: z.unknown().optional(),
});
const attachedPolicy = z.looseObject({
  Properties: z
    .looseObject({
      PolicyDocument: z.looseObject({ Statement: z.array(grant).optional() }).optional(),
      Users: z.array(z.unknown()).optional(),
    })
    .optional(),
});

/**
 * The media read path (AWS-8, issue #1013).
 *
 * One flat bucket holds public marketing media (`courses/`, `recap/`,
 * `dive-sites/`, `shop-logos/`) *and* imported waiver scans and payment receipts
 * (`import-waivers/`, `import-receipts/`) and physicians' evaluations recorded
 * against a medical referral (`medical-clearances/`, issue #1252) -- medical and
 * financial records read only server-side. Keys are namespaced by content type,
 * never by shop, so the only thing making one unguessable is a random suffix.
 *
 * That is why the fix is a distribution with an allowlist of behaviours rather
 * than a public bucket: what these assertions protect is not "the CDN exists"
 * but "the CDN cannot serve the scans". A future prefix added to
 * `PUBLIC_MEDIA_PREFIXES` that happens to match one of the private namespaces
 * fails here.
 */
/**
 * Built as a verified account sees it. The distribution is behind the
 * `cloudfrontVerified` context value (cdk.json), off until AWS lifts the
 * CreateDistribution gate; every assertion about what the CDN may serve is
 * about the shape it has once it exists.
 */
function template(context: Record<string, unknown> = { cloudfrontVerified: true }) {
  const app = new cdk.App({ context });
  return Template.fromStack(
    new InfraStack(app, "DiveDay", { env: { account: "123456789012", region: "us-east-1" } }),
  );
}

const distributionConfig = z.looseObject({
  CacheBehaviors: z
    .array(z.looseObject({ PathPattern: z.string(), TargetOriginId: z.string() }))
    .optional(),
  DefaultCacheBehavior: z.looseObject({ TargetOriginId: z.string() }),
  Origins: z.array(
    z.looseObject({
      Id: z.string(),
      S3OriginConfig: z.unknown().optional(),
      OriginAccessControlId: z.unknown().optional(),
    }),
  ),
});
type DistributionConfig = z.output<typeof distributionConfig>;

function mediaDistribution(context?: Record<string, unknown>): DistributionConfig {
  const distributions = (context ? template(context) : template()).findResources(
    "AWS::CloudFront::Distribution",
  );
  const media = Object.values(distributions).find((resource) =>
    String(
      z
        .looseObject({ DistributionConfig: z.looseObject({ Comment: z.string().optional() }) })
        .parse(resource.Properties).DistributionConfig.Comment ?? "",
    ).includes("DiveDay media"),
  );
  if (!media) throw new Error("expected a media CloudFront distribution");
  return z.looseObject({ DistributionConfig: distributionConfig }).parse(media.Properties)
    .DistributionConfig;
}

/**
 * Every key prefix the storage layer writes, read off its source rather than
 * restated here.
 *
 * Module scope because two describes need it: the write grant must cover
 * exactly these, and the edge must account for exactly these (issue #1352).
 */
function prefixesTheAppWrites(): string[] {
  // `MEDIA_KEY_PREFIXES`, not the nine `keyPrefix:` call sites it types.
  //
  // Two reasons, and the second bit while this change was being written. A
  // prefix that never appears as a call-site literal --
  // `provider.upload({ keyPrefix: someVariable })`, both the provider and its
  // factory being exported -- was invisible to a call-site scan, so the object
  // would store and then be unreachable at the edge with every test green:
  // the same shape as the bug this file now guards (issue #1352), one layer
  // down. `keyPrefix` is typed to that array now, so the door is shut at
  // compile time. And a scan for `keyPrefix: "..."` reads *prose* too -- a
  // docblock in that file naming a hypothetical prefix was duly counted as a
  // tenth one.
  const source = readFileSync(
    path.join(process.cwd(), "src/lib/platform/storage/index.ts"),
    "utf8",
  );
  const block = source.match(/export const MEDIA_KEY_PREFIXES = \[([^\]]+)\] as const;/);
  expect(block, "MEDIA_KEY_PREFIXES not found in src/lib/platform/storage/index.ts").not.toBeNull();
  const found = [...(block?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((match) => text(match[1]));
  // A read that came back empty or short would make every assertion below
  // vacuously true -- the one way a test that reads a file is worse than one
  // that restates a list. Pinned to the exact count rather than a floor, so a
  // new prefix has to come here and choose a side.
  expect(found.length, "MEDIA_KEY_PREFIXES did not parse as eleven prefixes").toBe(11);
  return [...new Set(found)].sort();
}

describe("media distribution", () => {
  /**
   * The account cleared CloudFront's verification gate, so the committed
   * value builds the distribution. It is pinned here because the flag is the
   * one thing standing between the template and a read path: a silent revert
   * to `false` takes every course photo, recap photo, dive-site image and shop
   * logo back to the 403 of issue #1013, and no other assertion here would
   * notice -- every one of them passes its own context.
   */
  it("is on by default, as the committed value", () => {
    const committed = JSON.parse(readFileSync(path.join(process.cwd(), "cdk.json"), "utf8"));
    expect(committed.context.cloudfrontVerified).toBe(true);
  });

  it("serves exactly the seven public prefixes", () => {
    const patterns = (mediaDistribution().CacheBehaviors ?? []).map((b) => b.PathPattern).sort();
    expect(patterns).toEqual([
      "arrival/*",
      "courses/*",
      "dive-sites/*",
      "recap/*",
      "shop-heroes/*",
      "shop-logos/*",
      "staff-profiles/*",
    ]);
  });

  /**
   * **The direction that was missing, and the reason two prefixes went missing
   * in it** (issue #1352).
   *
   * Everything else here asserts that the private namespaces are *absent* --
   * the property that matters most, and the one nothing may relax. But absence
   * is only half a partition: `shop-heroes` and `arrival` were in neither list,
   * so every negative assertion passed while a shop's storefront hero and a
   * diver's arrival photo were uploaded successfully and then served by
   * nothing. Not even a 403: the default behaviour is an origin on a reserved
   * TLD that can never resolve, so they landed in the black hole built for
   * `import-waivers/`, and the writer saw a save.
   *
   * So this states the whole partition against the prefixes the app actually
   * writes, read off its source: each is public or private, never both, never
   * neither. A new prefix now fails here until somebody decides which it is --
   * which is the decision worth forcing, because one answer publishes it to the
   * internet and the other makes it unreachable.
   */
  it("accounts for every prefix the app writes, as public or private and never both", () => {
    const written = prefixesTheAppWrites();
    const served = (mediaDistribution().CacheBehaviors ?? [])
      .map((b) => b.PathPattern.replace(/\/\*$/, ""))
      .sort();
    const privateNamespaces = written.filter((prefix) => !served.includes(prefix)).sort();

    // Stated as a literal so that moving a prefix from private to public is a
    // visible edit to this line rather than a silent re-derivation.
    expect(privateNamespaces).toEqual([
      "import-receipts",
      "import-waivers",
      "medical-clearances",
      "private-person-photos",
    ]);
    // And nothing is unaccounted for. There is deliberately no third assertion
    // that the two sets are disjoint: `privateNamespaces` is `written` minus
    // `served`, so it cannot intersect `served` by construction, and an
    // assertion that cannot fail reads like a guarantee while proving nothing.
    expect([...served, ...privateNamespaces].sort()).toEqual(written);
  });

  it("has no behaviour that could reach an imported scan, a receipt, or a physician's evaluation", () => {
    const patterns = (mediaDistribution().CacheBehaviors ?? []).map((b) => b.PathPattern);
    for (const pattern of patterns) {
      expect(pattern.startsWith("import-")).toBe(false);
      // The newest private namespace, and the most sensitive: a physician's
      // evaluation of one named diver (issue #1252).
      expect(pattern.startsWith("medical-clearances")).toBe(false);
      expect(pattern.startsWith("private-person-photos")).toBe(false);
      expect(pattern.startsWith("person-photos")).toBe(false);
      // A catch-all in the allowlist would publish the whole bucket.
      expect(pattern).not.toBe("*");
    }
  });

  /**
   * The default behaviour is the one an unmatched path lands on, so it must not
   * be the bucket. If it were, `import-waivers/x.pdf` or a physician's evaluation
   * under `medical-clearances/` would be served by the
   * distribution the bucket policy trusts.
   */
  it("does not point its default behaviour at the media bucket", () => {
    const config = mediaDistribution();
    const bucketOriginIds = config.Origins.filter((origin) => origin.S3OriginConfig).map(
      (origin) => origin.Id,
    );
    expect(bucketOriginIds.length).toBeGreaterThan(0);
    expect(bucketOriginIds).not.toContain(config.DefaultCacheBehavior.TargetOriginId);
    for (const behavior of config.CacheBehaviors ?? []) {
      expect(bucketOriginIds).toContain(behavior.TargetOriginId);
    }
  });

  it("reaches the bucket through an origin access control, not a public bucket", () => {
    const config = mediaDistribution();
    const bucketOrigin = config.Origins.find((origin) => origin.S3OriginConfig);
    expect(bucketOrigin?.OriginAccessControlId).toBeDefined();

    const buckets = template().findResources("AWS::S3::Bucket");
    const media = Object.values(buckets).find(
      (resource) =>
        z.looseObject({ BucketName: z.string().optional() }).parse(resource.Properties)
          .BucketName === "diveday-media",
    );
    expect(
      z
        .looseObject({
          PublicAccessBlockConfiguration: z.record(z.string(), z.boolean()).optional(),
        })
        .parse(media?.Properties)?.PublicAccessBlockConfiguration,
    ).toMatchObject({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    });
  });

  /**
   * The bucket policy is the other half of the OAC: `GetObject` is granted to
   * the distribution and to nothing else. A `Principal: "*"` here would undo
   * every assertion above.
   */
  it("grants object reads to the distribution alone", () => {
    const built = template();
    // The media bucket's own policy, found through the logical id its policy
    // names -- scanning every bucket policy in the stack would sweep in the
    // backup and visual-baseline buckets, whose posture is not this test's.
    const bucketLogicalId = Object.keys(built.findResources("AWS::S3::Bucket")).find((id) =>
      id.startsWith("MediaStorageBucket"),
    );
    expect(bucketLogicalId).toBeDefined();
    const policies = Object.values(built.findResources("AWS::S3::BucketPolicy")).filter(
      (resource) =>
        JSON.stringify(
          z.looseObject({ Bucket: z.unknown().optional() }).parse(resource.Properties).Bucket,
        ).includes(String(bucketLogicalId)),
    );
    expect(policies).toHaveLength(1);
    const policy = policies[0];
    if (!policy) throw new Error("expected a media bucket policy");
    const statements = z
      .looseObject({
        PolicyDocument: z.looseObject({ Statement: z.array(z.record(z.string(), z.unknown())) }),
      })
      .parse(policy.Properties).PolicyDocument.Statement;
    const reads = statements.filter(
      (statement) =>
        statement.Effect === "Allow" &&
        JSON.stringify(statement.Action ?? "").includes("s3:GetObject"),
    );
    expect(reads.length).toBeGreaterThan(0);
    for (const statement of reads) {
      expect(JSON.stringify(statement.Principal)).toContain("cloudfront.amazonaws.com");
    }
    // And nothing else on this bucket may allow an anonymous read.
    for (const statement of statements) {
      if (statement.Effect !== "Allow") continue;
      expect(JSON.stringify(statement.Principal ?? "")).not.toContain('"AWS":"*"');
    }
  });

  /**
   * Until the account is verified the stack must deploy without the
   * distribution at all -- and without opening the bucket to compensate.
   * The read path is simply absent: the same 403 the deployed stack answers
   * today, documented against MEDIA_PUBLIC_URL_BASE in config/env-registry.mjs.
   */
  /**
   * The alternate domain name (manual action `media-domain-name`).
   *
   * What these assertions are really about is the *stored* URL. Media URLs live
   * absolute in the rows that own the photo, so the hostname in
   * MEDIA_PUBLIC_URL_BASE is not a display detail -- it is a durable key. The
   * AWS-assigned `d111111abcdef8.cloudfront.net` names one distribution, and
   * every way of getting a new distribution (a recreate, an account move, the
   * region migration this repo has a runbook for) strands every row written
   * before it. So the property under test is that the alias, when configured,
   * reaches the one place that gets written down.
   */
  /**
   * **The app's own security headers stop at Next.** `src/features/platform/security-headers.ts`
   * is a `headers()` rule, so nothing it sets reaches a response CloudFront
   * serves -- and this behaviour used the AWS-managed CORS policy alone, which
   * adds `Access-Control-Allow-Origin: *` and no `nosniff`.
   *
   * Nothing under the public prefixes can be attacker-controlled HTML or SVG
   * today: every object goes through `processImage`, which refuses anything
   * outside `ALLOWED_IMAGE_CONTENT_TYPES` and re-encodes to JPEG. What these
   * two headers buy is the consequence of that ever slipping, and the
   * consequence got worse the day an alias made the media host a subdomain of
   * `dive.day` rather than a separate site on the Public Suffix List: script
   * executing there could set cookies on `.dive.day`. Both headers are inert
   * for an `<img>`, which is the only way these objects are meant to be read.
   */
  it("serves media with nosniff and a sandbox policy, which Next's own headers cannot reach", () => {
    const policies = Object.values(
      template().findResources("AWS::CloudFront::ResponseHeadersPolicy"),
    );
    const media = z
      .looseObject({
        Properties: z.looseObject({
          ResponseHeadersPolicyConfig: z.record(z.string(), z.unknown()),
        }),
      })
      .optional()
      .parse(policies.find((resource) => JSON.stringify(resource).includes("DiveDay media")));
    expect(media, "no response headers policy for the media behaviours").toBeDefined();
    const config = z
      .looseObject({
        SecurityHeadersConfig: z
          .looseObject({
            ContentTypeOptions: z.looseObject({ Override: z.boolean() }).optional(),
            ContentSecurityPolicy: z
              .looseObject({ ContentSecurityPolicy: z.string(), Override: z.boolean() })
              .optional(),
          })
          .optional(),
        CustomHeadersConfig: z
          .looseObject({ Items: z.array(z.looseObject({ Header: z.string(), Value: z.string() })) })
          .optional(),
        CorsConfig: z
          .looseObject({ AccessControlAllowOrigins: z.looseObject({ Items: z.array(z.string()) }) })
          .optional(),
      })
      .parse(media?.Properties.ResponseHeadersPolicyConfig);
    expect(config.SecurityHeadersConfig?.ContentTypeOptions?.Override).toBe(true);
    // In `SecurityHeadersConfig`, never `CustomHeadersConfig`: CloudFront
    // rejects the whole policy if a security header is set as a custom one,
    // and the deploy fails with `InvalidRequest`.
    expect(config.SecurityHeadersConfig?.ContentSecurityPolicy).toEqual({
      ContentSecurityPolicy: "sandbox",
      Override: true,
    });
    expect(config.CustomHeadersConfig?.Items?.map((item) => item.Header) ?? []).not.toContain(
      "Content-Security-Policy",
    );
    // And the allow-all CORS the managed policy provided is still provided:
    // media is read from pages and canvases that are not this origin.
    expect(config.CorsConfig?.AccessControlAllowOrigins.Items).toEqual(["*"]);
  });

  describe("with an alternate domain name", () => {
    const domained = {
      cloudfrontVerified: true,
      mediaDomainName: "media.dive.day",
      mediaCertificateArn:
        "arn:aws:acm:us-east-1:123456789012:certificate/00000000-1111-2222-3333-444444444444",
    };

    function distributionConfig(context: Record<string, unknown>) {
      const distributions = template(context).findResources("AWS::CloudFront::Distribution");
      const media = Object.values(distributions).find((resource) =>
        JSON.stringify(resource).includes("DiveDay media"),
      );
      expect(media).toBeDefined();
      return z
        .looseObject({
          Properties: z.looseObject({ DistributionConfig: z.record(z.string(), z.unknown()) }),
        })
        .parse(media).Properties.DistributionConfig;
    }

    it("serves the alias, on a certificate that must already exist in us-east-1", () => {
      const config = distributionConfig(domained);
      expect(config.Aliases).toEqual(["media.dive.day"]);
      expect(config.ViewerCertificate).toMatchObject({
        AcmCertificateArn: domained.mediaCertificateArn,
        MinimumProtocolVersion: "TLSv1.2_2021",
      });
    });

    it("writes the alias into MEDIA_PUBLIC_URL_BASE, which is the whole point", () => {
      const secret = JSON.stringify(
        template(domained).findResources("AWS::SecretsManager::Secret"),
      );
      expect(secret).toContain("MEDIA_PUBLIC_URL_BASE=https://media.dive.day");
    });

    it("still points at the AWS-assigned domain when no alias is configured", () => {
      const config = distributionConfig({ cloudfrontVerified: true });
      expect(config.Aliases).toBeUndefined();
      const secret = JSON.stringify(
        template({ cloudfrontVerified: true }).findResources("AWS::SecretsManager::Secret"),
      );
      expect(secret).toContain("MEDIA_PUBLIC_URL_BASE=https://");
      expect(secret).not.toContain("media.dive.day");
    });

    /**
     * **Every routing assertion in this file runs against the un-aliased
     * template**, because `mediaDistribution()` defaults to it -- so the
     * property the file exists to protect, that the CDN can serve the six
     * public prefixes and nothing else, is proven for only one of the two
     * shapes this construct now has.
     *
     * Rather than duplicate four assertions, this states the stronger thing
     * directly: an alternate domain name is a second *name* the distribution
     * answers on, never a second *path*, so everything about routing must come
     * out byte-identical. It is true by construction today -- the alias
     * properties are spread in after `defaultBehavior` and `additionalBehaviors`
     * and share no key with either -- and it stops being true the moment
     * somebody adds anything else to that branch: a `defaultRootObject`, an
     * extra behaviour, a CloudFront Function. Then this fails, and the four
     * assertions above stay honest without ever having been run twice.
     */
    it("changes what the distribution is called and nothing about what it serves", () => {
      const withAlias = mediaDistribution(domained);
      const withoutAlias = mediaDistribution({ cloudfrontVerified: true });
      expect(withAlias.CacheBehaviors).toEqual(withoutAlias.CacheBehaviors);
      expect(withAlias.DefaultCacheBehavior).toEqual(withoutAlias.DefaultCacheBehavior);
      expect(withAlias.Origins).toEqual(withoutAlias.Origins);
    });

    /**
     * The quiet failure this refuses: an alias silently dropped for a missing
     * certificate deploys a distribution that a resolving CNAME points at and
     * that answers every request with a TLS error -- while the deploy reports
     * success and the stack output looks right.
     */
    it("refuses to synthesize with only one half of the pair", () => {
      expect(() =>
        template({ cloudfrontVerified: true, mediaDomainName: "media.dive.day" }),
      ).toThrow(/go together/);
      expect(() =>
        template({ cloudfrontVerified: true, mediaCertificateArn: domained.mediaCertificateArn }),
      ).toThrow(/go together/);
    });

    /**
     * The value is interpolated into MEDIA_PUBLIC_URL_BASE, which three
     * allowlists parse back out as a host. A value that is not a hostname is a
     * misconfiguration that should stop at synth, not one that widens a policy.
     */
    it("refuses a domain name that is not a hostname", () => {
      for (const domainName of [
        "media.dive.day/../evil.example",
        "media.dive.day https://evil.example",
        "MEDIA.dive.day",
        "media.dive.day.",
        "media.dive.day:443",
        "-media.dive.day",
        "media",
        // Every label of an IPv4 literal is otherwise a legal hostname label,
        // and this one is the link-local metadata address. It cannot hold an
        // ACM certificate, so nobody reaches this state without already owning
        // the deploy -- but it would land in next.config.ts's remotePatterns as
        // an allowlisted image origin, leaving only Next's own private-IP guard
        // between it and /_next/image. Ours to refuse, not theirs to catch.
        "169.254.169.254",
      ]) {
        expect(() => template({ ...domained, mediaDomainName: domainName }), domainName).toThrow(
          /not a hostname/,
        );
      }
    });
  });

  describe("before the account is verified", () => {
    it("leaves the distribution out", () => {
      const off = template({ cloudfrontVerified: false });
      expect(Object.keys(off.findResources("AWS::CloudFront::Distribution"))).toEqual([]);
      expect(Object.keys(off.findResources("AWS::CloudFront::OriginAccessControl"))).toEqual([]);
      expect(Object.keys(off.findOutputs("MediaDistributionDomain"))).toEqual([]);
    });

    it("still grants nobody a read of the bucket, anonymous or otherwise", () => {
      const off = template({ cloudfrontVerified: false });
      const bucketLogicalId = Object.keys(off.findResources("AWS::S3::Bucket")).find((id) =>
        id.startsWith("MediaStorageBucket"),
      );
      expect(bucketLogicalId).toBeDefined();
      const policies = Object.values(off.findResources("AWS::S3::BucketPolicy")).filter(
        (resource) =>
          JSON.stringify(
            z.looseObject({ Bucket: z.unknown().optional() }).parse(resource.Properties).Bucket,
          ).includes(String(bucketLogicalId)),
      );
      for (const policy of policies) {
        const statements = z
          .looseObject({
            PolicyDocument: z.looseObject({
              Statement: z.array(z.record(z.string(), z.unknown())),
            }),
          })
          .parse(policy.Properties).PolicyDocument.Statement;
        // With no distribution there is no reader to grant: the only statements
        // left are the SSL-enforcing denies.
        expect(statements.filter((statement) => statement.Effect === "Allow")).toEqual([]);
      }
    });

    it("points the app at the bucket endpoint, the documented 403, rather than at nothing", () => {
      const off = template({ cloudfrontVerified: false });
      const secret = JSON.stringify(off.findResources("AWS::SecretsManager::Secret"));
      expect(secret).toContain("MEDIA_PUBLIC_URL_BASE=https://");
      expect(secret).toContain(".s3.");
      expect(secret).not.toContain("MediaDistribution");
    });
  });
});

/**
 * **The one credential that may read a private object back, and the one prefix
 * it may read** (issue #1283).
 *
 * The assertions above prove the CDN cannot serve a physician's evaluation.
 * This proves the other half: the app itself *can* fetch one, and can fetch
 * nothing else -- because #1252 shipped the upload with no read grant at all,
 * so a shop stored the most sensitive document the product holds and could
 * never open it.
 *
 * The failure this guards against is a widening: somebody needing a read path
 * for some other prefix and reaching for the statement that already exists.
 * A `GetObject` on `arnForObjects("*")` would let one bug in a URL column turn
 * this credential into a reader of every imported waiver scan and payment
 * receipt in the bucket.
 */
describe("the media uploader credential", () => {
  /**
   * **The media uploader's own statements, and nobody else's.**
   *
   * Flattening every `AWS::IAM::Policy` in the stack was the first version of
   * this and it proved less than its name: `some statement mentions the
   * prefix` is satisfied by an unrelated principal, and a *second* GetObject on
   * this user scoped to `arnForObjects("*")` would pass while being exactly the
   * widening these cases exist to catch. So the policy is resolved by the user
   * it is attached to, and the assertion is over *every* read it grants.
   */
  function uploaderStatements(): z.output<typeof grant>[] {
    const t = template();
    const user = Object.keys(t.findResources("AWS::IAM::User")).find((id) =>
      id.startsWith("MediaUploaderUser"),
    );
    expect(user, "MediaUploaderUser is not in the stack").toBeDefined();
    const policies = z
      .array(attachedPolicy)
      .parse(Object.values(t.findResources("AWS::IAM::Policy")));
    const mine = policies.filter((policy) =>
      JSON.stringify(policy.Properties?.Users ?? []).includes(text(user)),
    );
    expect(mine.length, "no policy is attached to MediaUploaderUser").toBeGreaterThan(0);
    return mine.flatMap((policy) => policy.Properties?.PolicyDocument?.Statement ?? []);
  }

  it("may read only private evidence needed by authorized document routes and exports", () => {
    const reads = uploaderStatements().filter((statement) =>
      [statement.Action].flat().includes("s3:GetObject"),
    );
    // It has one, because without it the upload buys retention liability with
    // no retrieval value -- a shop stores the most sensitive document the
    // product holds and can never open it (issue #1283).
    expect(reads).toHaveLength(1);
    expect(reads[0]?.Sid).toBe("ReadPrivateEvidenceOnly");
    // *Every* read this credential grants is scoped to that prefix. The
    // resource is a CloudFormation join around the bucket ARN; the prefix is
    // the literal that matters.
    for (const read of reads) {
      for (const prefix of [
        "medical-clearances",
        "import-waivers",
        "import-receipts",
        "private-person-photos",
      ])
        expect(JSON.stringify(read.Resource)).toContain(`/${prefix}/*`);
      expect([read.Resource].flat()).toHaveLength(4);
    }
  });

  it("never grants read across the whole media bucket", () => {
    // The widening this exists to catch, stated as the thing that must not be
    // true rather than as a property of one named statement: a GetObject whose
    // resource ends at `/*` on the bucket root would cover import-waivers/ and
    // every public photo as well; only private evidence needs this principal
    // to read its bytes back.
    for (const statement of uploaderStatements()) {
      if (![statement.Action].flat().includes("s3:GetObject")) continue;
      const resource = JSON.stringify(statement.Resource);
      expect(resource).not.toMatch(/"\/\*"/);
    }
  });
});

/**
 * **The write grant names the prefixes the app writes, and no more** (issue
 * #1349).
 *
 * `deleteS3Image` now refuses a key whose signed path is not the object it
 * names, and this is the wall behind that check rather than a restatement of
 * it: the credential holds `DeleteObject`, the caller's key is the only thing
 * deciding *which* object, and the grant used to be `arnForObjects("*")` -- so
 * a key that escaped its namespace was a delete anywhere in the bucket.
 *
 * The list is read out of `src/lib/platform/storage/index.ts` rather than restated here,
 * because a short list fails *silently*: `s3ImageStorageProvider.upload`
 * returns `{ status: "failed" }` on a non-ok response instead of throwing, so
 * the tenth prefix somebody adds next year would surface as a shop's upload not
 * sticking, with nothing in the logs naming IAM. The issue that asked for this
 * listed seven of the nine, which is the mistake this reads a file to avoid.
 */
describe("the media uploader's write grant", () => {
  function writeStatement(): z.output<typeof grant> {
    const t = template();
    const user = Object.keys(t.findResources("AWS::IAM::User")).find((id) =>
      id.startsWith("MediaUploaderUser"),
    );
    const policies = z
      .array(attachedPolicy)
      .parse(Object.values(t.findResources("AWS::IAM::Policy")));
    const statements = policies
      .filter((policy) => JSON.stringify(policy.Properties?.Users ?? []).includes(text(user)))
      .flatMap((policy) => policy.Properties?.PolicyDocument?.Statement ?? []);
    const write = statements.find((statement) =>
      [statement.Action].flat().includes("s3:DeleteObject"),
    );
    expect(write, "no DeleteObject statement on MediaUploaderUser").toBeDefined();
    return grant.parse(write);
  }

  /** The literal tail of a CloudFormation `Fn::Join` around the bucket ARN. */
  function grantedKeyPattern(resource: unknown): string {
    const join = z
      .looseObject({ "Fn::Join": z.tuple([z.string(), z.array(z.unknown())]).optional() })
      .parse(resource)?.["Fn::Join"];
    const tail = (join?.[1] ?? [])
      .filter((part): part is string => typeof part === "string")
      .join("");
    return tail.replace(/^\//, "");
  }

  /** Every `keyPrefix` the storage layer writes under, read off the source. */
  it("grants write on exactly the prefixes the storage layer writes", () => {
    const granted = [
      ...new Set([writeStatement().Resource].flat().map((resource) => grantedKeyPattern(resource))),
    ]
      .map((pattern) => pattern.replace(/\/\*$/, ""))
      .sort();
    expect(granted).toEqual(prefixesTheAppWrites());
  });

  it("allows exact-version deletion within the same write namespaces", () => {
    expect([writeStatement().Action].flat()).toContain("s3:DeleteObjectVersion");
  });

  it("never grants write across the whole media bucket", () => {
    // Stated as the thing that must not be true rather than as a property of
    // the named statement, so a second, wider write statement added later is
    // caught too. A resource ending at `/*` on the bucket root is the shape
    // that made an escaped key a delete anywhere.
    const resource = JSON.stringify(writeStatement().Resource);
    expect(resource).not.toMatch(/"\/\*"/);
  });
});

describe("media version recovery", () => {
  it("lists versions only under managed prefixes", () => {
    const policies = Object.values(template().findResources("AWS::IAM::Policy"));
    const statements = z
      .array(
        z.looseObject({
          Sid: z.string().optional(),
          Action: z.union([z.string(), z.array(z.string())]),
          Condition: z.unknown().optional(),
        }),
      )
      .parse(policies.flatMap((policy) => policy.Properties.PolicyDocument.Statement));
    const list = statements.find((statement) => statement.Sid === "ListMediaVersionsOnly");
    expect(list?.Action).toBe("s3:ListBucketVersions");
    expect(list?.Condition).toEqual({
      StringLike: { "s3:prefix": prefixesTheAppWrites().map((prefix) => `${prefix}/*`) },
    });
  });
  it("retains noncurrent media for 30 days without expiring current evidence", () => {
    expect(() => {
      template().hasResourceProperties("AWS::S3::Bucket", {
        VersioningConfiguration: { Status: "Enabled" },
        LifecycleConfiguration: {
          Rules: [
            {
              Id: "abort-incomplete-media-uploads",
              Status: "Enabled",
              AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 },
              NoncurrentVersionExpiration: { NoncurrentDays: 30 },
            },
          ],
        },
      });
    }).not.toThrow();
  });
});
