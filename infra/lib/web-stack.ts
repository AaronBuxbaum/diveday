import { readFileSync } from "node:fs";
import path from "node:path";
import * as cdk from "aws-cdk-lib";
import * as appsync from "aws-cdk-lib/aws-appsync";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { SqsEventSource } from "aws-cdk-lib/aws-lambda-event-sources";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import * as sqs from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";
import { APP_SETTINGS_SECRET_NAME } from "./stack/shared";
import { frontCode, gateCode } from "./web-gate";

const ASSETS = "_assets";
const RELEASES = "_releases";
const CACHE = "_cache";
const LIVE_NAMESPACE = "manifest";

export interface WebStackProps extends cdk.StackProps {
  /** The `.open-next` directory `open-next build` wrote. */
  readonly build: string;
  /** Path patterns the build says are plain files, from `open-next.output.json`. */
  readonly files: readonly string[];
  /** The commit the real site is built from. Left out, this is a private copy with made-up data. */
  readonly commit?: string;
}

/**
 * The app on pay-per-request AWS (issue #4219): one Lambda Web Function behind CloudFront, with its page files,
 * its shared page cache and its live messages. Nothing in it outlives the stack; the data is in Neon and the
 * media bucket.
 */
export class WebStack extends cdk.Stack {
  private readonly build: string;

  constructor(scope: Construct, id: string, { build, files, commit, ...props }: WebStackProps) {
    super(scope, id, props);
    this.build = build;

    const site = commit ? this.realSite(commit) : this.privateCopy();

    const bucket = new s3.Bucket(this, "Files", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    this.copyFiles(bucket);

    const tags = new dynamodb.Table(this, "Tags", {
      partitionKey: { name: "tag", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "path", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const refreshes = this.refreshQueue();
    const live = this.liveMessages();

    const app = new lambda.WebFunction(this, "App", {
      webFunctionName: `${this.stackName}-app`,
      code: lambda.WebFunctionCode.fromAssetToManagedBucket(
        path.join(build, "server-functions", "default"),
        { copyOptions: { logGroup: this.logGroup("PackageLogs") } },
      ),
      runtime: lambda.WebFunctionRuntime.NODEJS_26_X,
      entryPoint: site.entryPoint,
      timeout: cdk.Duration.minutes(5),
      logGroup: this.logGroup("AppLogs"),
      defaultEndpointAuth: lambda.WebFunctionAuthType.IAM_AUTH,
      defaultEndpoint: { maxEnvironments: 5, rateLimit: 200 },
      environment: {
        NODE_ENV: "production",
        NODE_OPTIONS: "--max-old-space-size=1536",
        ...site.environment,
        LIVE_EVENTS_HOST: live.httpDns,
        CACHE_BUCKET_NAME: bucket.bucketName,
        CACHE_BUCKET_REGION: this.region,
        CACHE_BUCKET_KEY_PREFIX: CACHE,
        CACHE_DYNAMO_TABLE: tags.tableName,
        REVALIDATION_QUEUE_URL: refreshes.queueUrl,
        REVALIDATION_QUEUE_REGION: this.region,
      },
    });
    bucket.grantReadWrite(app, `${CACHE}/*`);
    tags.grantReadWriteData(app);
    refreshes.grantSendMessages(app);
    this.allowLive(app, live);

    site.allow(app);

    const scripts = files.filter((pattern) => /^[\w-]+\.js$/.test(pattern));
    const release = commit ? this.release(app, bucket, scripts) : undefined;
    const endpoint = release?.endpoint ?? app.endpoint;
    const distribution = this.distribution({
      endpoint,
      bucket,
      live,
      files,
      front: site.front,
      released: release && { scripts, folder: release.folder },
    });
    endpoint.grants.invoke(
      new iam.ServicePrincipal("cloudfront.amazonaws.com", {
        conditions: { StringEquals: { "aws:SourceArn": distribution.distributionArn } },
      }),
    );

    new cdk.CfnOutput(this, "Origin", {
      value: `https://${distribution.distributionDomainName}`,
      description: "Where this copy answers",
    });
  }

  private privateCopy(): Site {
    const secret = (name: string, description: string, allowedPattern: string) =>
      new cdk.CfnParameter(this, name, { noEcho: true, description, allowedPattern }).valueAsString;
    const databaseUrl = secret(
      "DatabaseUrl",
      "Pooled Postgres URL of the trial database",
      "postgres.+",
    );
    const authSecret = secret("AuthSecret", "Signs sessions and links", "[A-Za-z0-9]{32,}");
    const accessKey = secret("AccessKey", "Opens the private copy", "[A-Za-z0-9]{24,128}");
    const appHost = new cdk.CfnParameter(this, "AppHost", {
      default: "",
      description: "This copy's own https origin, known after its first deploy",
      allowedPattern: "(https://[a-z0-9.-]+)?",
    }).valueAsString;
    return {
      entryPoint: "index.mjs",
      environment: {
        APP_HOST: appHost,
        AUTH_SECRET: authSecret,
        DATABASE_URL: databaseUrl,
        NEXT_PUBLIC_SENTRY_DSN: "",
      },
      front: gateCode(accessKey),
      allow: () => {},
    };
  }

  /** Its settings are too many for a function's environment, so `infra/web/boot.mjs` reads them as it starts. */
  private realSite(commit: string): Site {
    const settings = secretsmanager.Secret.fromSecretNameV2(
      this,
      "Settings",
      APP_SETTINGS_SECRET_NAME,
    );
    const version = new cdk.CfnParameter(this, "SettingsVersion", {
      description: "The version of the app's settings this release reads, so an undo reads its own",
      allowedPattern: "[A-Za-z0-9-]{32,64}",
    }).valueAsString;
    return {
      entryPoint: "boot.mjs",
      environment: {
        DEPLOY_ENV: "production",
        DEPLOY_COMMIT: commit,
        SETTINGS_SECRET: APP_SETTINGS_SECRET_NAME,
        SETTINGS_VERSION: version,
      },
      front: frontCode(),
      allow: (app) => settings.grantRead(app),
    };
  }

  /**
   * A deploy moves the app's own endpoint, which no visitor reaches, to the new revision. Visitors stay on
   * `LiveRevision` until `scripts/aws-app.mjs promote` changes it (ADR 20270102-app-goes-live-after-a-check).
   * The scripts with a fixed address move with them: an offline worker refuses the pages of another build.
   */
  private release(app: lambda.WebFunction, bucket: s3.Bucket, scripts: readonly string[]): Release {
    const build = readFileSync(path.join(this.build, "assets", "BUILD_ID"), "utf8").trim();
    this.copyScripts(bucket, build, scripts);
    app.resourceRevision.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);
    const revision = (id: string, description: string) =>
      new cdk.CfnParameter(this, id, { default: "", description }).valueAsString;
    const live = revision("LiveRevision", "The revision visitors get; empty on the first deploy");
    const previous = revision("PreviousRevision", "The revision an undo goes back to");
    const liveBuild = revision("LiveBuild", "The build of the revision visitors get");
    const previousBuild = revision("PreviousBuild", "The build an undo goes back to");
    const first = new cdk.CfnCondition(this, "FirstDeploy", {
      expression: cdk.Fn.conditionEquals(live, ""),
    });
    const served = (fresh: string, kept: string) =>
      cdk.Fn.conditionIf(first.logicalId, fresh, kept).toString();
    new cdk.CfnOutput(this, "Undo", { value: `${previous} ${previousBuild}` });
    new cdk.CfnOutput(this, "NewBuild", { value: build });
    new cdk.CfnOutput(this, "NewRevision", { value: app.revisionId });
    new cdk.CfnOutput(this, "Candidate", { value: app.endpoint.domainName });
    const endpoint = new lambda.WebFunctionEndpoint(this, "LiveEndpoint", {
      webFunction: app,
      endpointName: "live",
      authType: lambda.WebFunctionAuthType.IAM_AUTH,
      traffic: lambda.WebFunctionTraffic.single(served(app.revisionId, live)),
      maxEnvironments: 10,
    });
    return { endpoint, folder: `/${RELEASES}/${served(build, liveBuild)}` };
  }

  private logGroup(id: string): logs.LogGroup {
    return new logs.LogGroup(this, id, {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
  }

  private copyFiles(bucket: s3.Bucket): void {
    const copy = (id: string, from: string, to: string, options: CopyOptions) =>
      new s3deploy.BucketDeployment(this, id, {
        sources: [s3deploy.Source.asset(path.join(this.build, from), { exclude: options.exclude })],
        destinationBucket: bucket,
        destinationKeyPrefix: to,
        prune: false,
        memoryLimit: 1024,
        cacheControl: options.cacheControl,
        logGroup: copyLogs,
      });
    const copyLogs = this.logGroup("CopyLogs");
    copy("HashedFiles", "assets/_next", `${ASSETS}/_next`, {
      // The service worker saves only files marked immutable, and offline roll call opens from what it saved.
      cacheControl: [s3deploy.CacheControl.fromString("public, max-age=31536000, immutable")],
    });
    copy("PublicFiles", "assets", ASSETS, {
      exclude: ["_next"],
      cacheControl: [s3deploy.CacheControl.fromString("public, max-age=0, must-revalidate")],
    });
    copy("PageCache", "cache", CACHE, {});
  }

  private copyScripts(bucket: s3.Bucket, build: string, scripts: readonly string[]): void {
    new s3deploy.BucketDeployment(this, "ReleaseScripts", {
      sources: scripts.map((name) =>
        s3deploy.Source.data(name, readFileSync(path.join(this.build, "assets", name), "utf8")),
      ),
      destinationBucket: bucket,
      destinationKeyPrefix: `${RELEASES}/${build}`,
      prune: false,
      retainOnDelete: true,
      cacheControl: [s3deploy.CacheControl.fromString("public, max-age=0, must-revalidate")],
      logGroup: this.logGroup("ScriptLogs"),
    });
  }

  private refreshQueue(): sqs.Queue {
    const queue = new sqs.Queue(this, "Refreshes", {
      fifo: true,
      enforceSSL: true,
      receiveMessageWaitTime: cdk.Duration.seconds(20),
    });
    const refresher = new lambda.Function(this, "Refresher", {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: "index.handler",
      code: lambda.Code.fromAsset(path.join(this.build, "revalidation-function")),
      timeout: cdk.Duration.seconds(30),
      logGroup: this.logGroup("RefresherLogs"),
    });
    refresher.addEventSource(new SqsEventSource(queue, { batchSize: 5 }));
    return queue;
  }

  private liveMessages(): appsync.EventApi {
    const signed = { authorizationType: appsync.AppSyncAuthorizationType.IAM };
    const live = new appsync.EventApi(this, "Live", {
      apiName: `${this.stackName}-live`,
      authorizationConfig: {
        authProviders: [signed],
        connectionAuthModeTypes: [appsync.AppSyncAuthorizationType.IAM],
        defaultPublishAuthModeTypes: [appsync.AppSyncAuthorizationType.IAM],
        defaultSubscribeAuthModeTypes: [appsync.AppSyncAuthorizationType.IAM],
      },
    });
    live.addChannelNamespace(LIVE_NAMESPACE);
    return live;
  }

  private allowLive(app: lambda.WebFunction, live: appsync.EventApi): void {
    app.addToRolePolicy(
      new iam.PolicyStatement({ actions: ["appsync:EventConnect"], resources: [live.apiArn] }),
    );
    app.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["appsync:EventPublish", "appsync:EventSubscribe"],
        resources: [`${live.apiArn}/channelNamespace/${LIVE_NAMESPACE}`],
      }),
    );
  }

  private imageOrigin(bucket: s3.Bucket): cloudfront.IOrigin {
    const images = new lambda.Function(this, "Images", {
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      handler: "index.handler",
      code: lambda.Code.fromAsset(path.join(this.build, "image-optimization-function")),
      memorySize: 1536,
      timeout: cdk.Duration.seconds(25),
      logGroup: this.logGroup("ImagesLogs"),
      environment: {
        BUCKET_NAME: bucket.bucketName,
        BUCKET_KEY_PREFIX: ASSETS,
      },
    });
    bucket.grantRead(images, `${ASSETS}/*`);
    return origins.FunctionUrlOrigin.withOriginAccessControl(
      images.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM }),
    );
  }

  private distribution({ endpoint, bucket, live, files, front, released }: DistributionParts) {
    const signer = new cloudfront.FunctionUrlOriginAccessControl(this, "AppAccess", {
      signing: cloudfront.Signing.SIGV4_ALWAYS_AMZ_AUTH,
    });
    const gate = new cloudfront.Function(this, "Gate", {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(front),
    });
    const everything = {
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
    };
    const from = (originPath: string): cloudfront.BehaviorOptions => ({
      origin: origins.S3BucketOrigin.withOriginAccessControl(bucket, { originPath }),
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
    });
    const file = from(`/${ASSETS}`);
    const script = released && from(released.folder);
    return new cloudfront.Distribution(this, "Site", {
      comment: this.stackName,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        ...everything,
        origin: new origins.HttpOrigin(endpoint.domainName, {
          originAccessControlId: signer.originAccessControlId,
          readTimeout: cdk.Duration.seconds(60),
        }),
        functionAssociations: [
          { function: gate, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
        ],
      },
      additionalBehaviors: {
        "_next/image*": {
          origin: this.imageOrigin(bucket),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: new cloudfront.CachePolicy(this, "ImageCache", {
            queryStringBehavior: cloudfront.CacheQueryStringBehavior.allowList("url", "w", "q"),
            headerBehavior: cloudfront.CacheHeaderBehavior.allowList("Accept"),
            defaultTtl: cdk.Duration.days(1),
          }),
        },
        "event/realtime": { ...everything, origin: new origins.HttpOrigin(live.realtimeDns) },
        ...Object.fromEntries(files.map((pattern) => [pattern, file])),
        ...(script && Object.fromEntries(released.scripts.map((name) => [name, script]))),
      },
    });
  }
}

type CopyOptions = {
  readonly exclude?: string[];
  readonly cacheControl?: s3deploy.CacheControl[];
};

type Site = {
  readonly entryPoint: string;
  readonly environment: Record<string, string>;
  /** What CloudFront runs before every app request. */
  readonly front: string;
  readonly allow: (app: lambda.WebFunction) => void;
};

type Release = {
  readonly endpoint: lambda.WebFunctionEndpoint;
  /** Where in the bucket the scripts of the version visitors get are. */
  readonly folder: string;
};

type DistributionParts = {
  readonly endpoint: lambda.WebFunctionEndpoint;
  readonly bucket: s3.Bucket;
  readonly live: appsync.EventApi;
  readonly files: readonly string[];
  readonly front: string;
  readonly released?: { readonly scripts: readonly string[]; readonly folder: string };
};
