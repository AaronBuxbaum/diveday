import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import * as cdk from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { afterAll, describe, expect, it } from "vitest";
import { frontCode, gateCode } from "./web-gate";
import { WebStack } from "./web-stack";

const build = mkdtempSync(path.join(tmpdir(), "diveday-open-next-"));
for (const part of [
  "assets/_next",
  "cache",
  "server-functions/default",
  "revalidation-function",
  "image-optimization-function",
]) {
  mkdirSync(path.join(build, part), { recursive: true });
  writeFileSync(path.join(build, part, "index.mjs"), "");
}
writeFileSync(path.join(build, "assets", "manifest-sw.js"), "worker");
writeFileSync(path.join(build, "assets", "BUILD_ID"), "build-1\n");
afterAll(() => rmSync(build, { recursive: true, force: true }));

const template = Template.fromStack(
  new WebStack(new cdk.App(), "DiveDayTrial", {
    env: { region: "us-east-1" },
    build,
    files: ["_next/*", "manifest-sw.js"],
  }),
);

type Matched = Parameters<Template["hasResourceProperties"]>;
const has = (...match: Matched) =>
  expect(() => template.hasResourceProperties(...match)).not.toThrow();

describe("the app's AWS stack", () => {
  it("answers only through its own CloudFront site", () => {
    has("AWS::Lambda::WebFunctionEndpoint", { AuthType: "IamAuth" });
    has("AWS::Lambda::ResourcePolicy", {
      PolicyDocument: {
        Statement: [
          Match.objectLike({
            Principal: { Service: "cloudfront.amazonaws.com" },
            Condition: { StringEquals: { "aws:SourceArn": Match.anyValue() } },
          }),
        ],
      },
    });
    template.allResourcesProperties("AWS::Lambda::Url", { AuthType: "AWS_IAM" });
  });

  it("keeps the database address, signing secret and access key out of the template", () => {
    for (const name of ["DatabaseUrl", "AuthSecret", "AccessKey"])
      expect(Object.values(template.findParameters(name, { NoEcho: true }))).toEqual([
        expect.not.objectContaining({ Default: expect.anything() }),
      ]);
    expect(Object.keys(template.findOutputs("*"))).toEqual(["Origin"]);
  });

  it("marks hashed page files immutable, which offline roll call depends on", () => {
    has("Custom::CDKBucketDeployment", {
      DestinationBucketKeyPrefix: "_assets/_next",
      SystemMetadata: { "cache-control": "public, max-age=31536000, immutable" },
    });
  });

  it("lets the app send and sign for the manifest channel alone", () => {
    has("AWS::IAM::Policy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: ["appsync:EventPublish", "appsync:EventSubscribe"],
            Resource: {
              "Fn::Join": [
                "",
                Match.arrayWith([Match.stringLikeRegexp("channelNamespace/manifest$")]),
              ],
            },
          }),
        ]),
      },
    });
  });

  it("leaves nothing behind when it is deleted", () => {
    const kept = Object.entries(template.toJSON().Resources ?? {}).filter(([, resource]) =>
      JSON.stringify(resource).includes('"DeletionPolicy":"Retain"'),
    );
    expect(kept).toEqual([]);
  });
});

describe("the real site", () => {
  const site = Template.fromStack(
    new WebStack(new cdk.App(), "DiveDayWeb", {
      env: { region: "us-east-1" },
      stackName: "diveday-web",
      build,
      files: ["_next/*", "manifest-sw.js"],
      commit: "a".repeat(40),
    }),
  );
  const siteHas = (...match: Matched) =>
    expect(() => site.hasResourceProperties(...match)).not.toThrow();

  it("keeps visitors on the revision they have until it is told otherwise", () => {
    siteHas("AWS::Lambda::WebFunctionEndpoint", {
      EndpointName: "live",
      RevisionWeights: [
        Match.objectLike({
          RevisionId: {
            "Fn::If": ["FirstDeploy", Match.anyValue(), { Ref: "LiveRevision" }],
          },
        }),
      ],
    });
  });

  it("gives visitors the offline worker of the version they have, not of the one being tried", () => {
    siteHas("Custom::CDKBucketDeployment", {
      DestinationBucketKeyPrefix: "_releases/build-1",
      RetainOnDelete: true,
    });
    const [distribution] = Object.values(site.findResources("AWS::CloudFront::Distribution"));
    const { Origins, CacheBehaviors } = distribution?.Properties.DistributionConfig ?? {};
    const worker = CacheBehaviors.find(
      ({ PathPattern }: { PathPattern: string }) => PathPattern === "manifest-sw.js",
    );
    const origin = Origins.find(({ Id }: { Id: string }) => Id === worker.TargetOriginId);
    expect(origin.OriginPath).toEqual({
      "Fn::Join": [
        "",
        ["/_releases/", { "Fn::If": ["FirstDeploy", "build-1", { Ref: "LiveBuild" }] }],
      ],
    });
  });

  it("keeps every old revision, so an undo has somewhere to go", () => {
    expect(() =>
      site.allResources("AWS::Lambda::WebFunctionRevision", {
        DeletionPolicy: "Retain",
        UpdateReplacePolicy: "Retain",
      }),
    ).not.toThrow();
  });

  it("sends CloudFront to the visitors' endpoint, never to the one being tried", () => {
    const [distribution] = Object.values(site.findResources("AWS::CloudFront::Distribution"));
    const origins = JSON.stringify(distribution?.Properties.DistributionConfig.Origins);
    expect(origins).toContain("LiveEndpoint");
    expect(origins).not.toContain("AppEndpoint");
  });

  it("names its settings and carries none of them", () => {
    siteHas("AWS::Lambda::WebFunctionRevision", {
      ServiceConfig: Match.objectLike({
        EnvironmentVariables: Match.objectLike({
          DEPLOY_ENV: "production",
          DEPLOY_COMMIT: "a".repeat(40),
          SETTINGS_VERSION: { Ref: "SettingsVersion" },
        }),
      }),
    });
    expect(Object.keys(site.findParameters("*", { NoEcho: true }))).toEqual([]);
  });

  it("tells the app who is asking, whatever the browser claims", () => {
    const passed = runInNewContext(`${frontCode()}; handler(event)`, {
      event: {
        viewer: { ip: "203.0.113.7" },
        request: {
          headers: {
            host: { value: "www.dive.day" },
            "x-vercel-forwarded-for": { value: "10.0.0.1" },
          },
        },
      },
    });
    expect(passed.headers["x-vercel-forwarded-for"].value).toBe("203.0.113.7");
    expect(passed.headers["x-forwarded-host"].value).toBe("www.dive.day");
  });
});

describe("the gate in front of a private copy", () => {
  const KEY = "k".repeat(32);
  const ask = (request: object) =>
    runInNewContext(`${gateCode(KEY)}; handler(event)`, {
      event: {
        viewer: { ip: "203.0.113.7" },
        request: {
          method: "GET",
          uri: "/shop",
          querystring: {},
          cookies: {},
          headers: {
            host: { value: "d1.cloudfront.net" },
            "x-forwarded-host": { value: "evil.example" },
            "x-vercel-forwarded-for": { value: "10.0.0.1" },
          },
          ...request,
        },
      },
    });

  it.each([
    ["no key", {}],
    ["a wrong key", { querystring: { key: { value: "nope" } } }],
    ["a wrong cookie", { cookies: { "diveday-trial": { value: "nope" } } }],
    ["a write with no cookie", { method: "POST" }],
  ])("refuses %s", (_, request) => {
    expect(ask(request).statusCode).toBe(403);
  });

  it("swaps the key for a cookie and drops it from the address", () => {
    const answer = ask({ querystring: { key: { value: KEY } } });
    expect(answer.statusCode).toBe(302);
    expect(answer.headers.location.value).toBe("/shop");
    expect(answer.cookies["diveday-trial"].attributes).toContain("HttpOnly");
  });

  it("passes a visitor with the cookie on, under the address and host CloudFront saw", () => {
    const passed = ask({ cookies: { "diveday-trial": { value: KEY } } });
    expect(passed.headers["x-forwarded-host"].value).toBe("d1.cloudfront.net");
    expect(passed.headers["x-vercel-forwarded-for"].value).toBe("203.0.113.7");
  });
});
