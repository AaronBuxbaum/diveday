import { describe, expect, it } from "vitest";
import { VECTOR_LABEL_HOSTS } from "@/lib/sites/basemap";
import { ARRIVAL_MAP_PROBES, MAP_REACHABILITY_PROBES } from "@/lib/sites/maps";
import {
  CSP_REPORT_PATH,
  enforcedPolicy,
  reportingEndpointsHeader,
} from "./content-security-policy";

const base = { denyFraming: true } as const;

/** Every optional host-adding switch on at once, so nothing escapes the sweep. */
const everyOption = {
  rumRegion: "us-east-1",
  rumIdentityPoolId: "us-east-1:00000000-0000-0000-0000-000000000000",
  mediaRegion: "us-east-1",
  mediaPublicUrlBase: "https://media.dive.day",
  metaSignup: true,
  vectorLabels: true,
  development: true,
} as const;

/** The directives of one serialized policy, keyed by name. */
function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split("; ").map((entry) => {
      const [name, ...sources] = entry.split(" ");
      return [name ?? "", sources];
    }),
  );
}

describe("the policy", () => {
  it("carries every directive, in a fixed order", () => {
    // An exact list: a directive arriving or leaving changes what the browser blocks.
    expect([...directives(enforcedPolicy(base)).keys()]).toEqual([
      "default-src",
      "script-src",
      "style-src",
      "img-src",
      "font-src",
      "connect-src",
      "frame-src",
      "worker-src",
      "manifest-src",
      "media-src",
      "object-src",
      "base-uri",
      "form-action",
      "frame-ancestors",
      "report-uri",
      "report-to",
    ]);
  });

  it("drops frame-ancestors, and only frame-ancestors, for an embed request", () => {
    const deny = directives(enforcedPolicy(base));
    const embed = directives(enforcedPolicy({ denyFraming: false }));
    expect(embed.has("frame-ancestors")).toBe(false);
    // The framing exception is about who may frame the page, never about
    // whether the page itself is guarded.
    deny.delete("frame-ancestors");
    expect(embed).toEqual(deny);
  });

  it("names both reporting mechanisms, at the endpoint the route serves", () => {
    const policy = directives(enforcedPolicy(base));
    expect(policy.get("report-uri")).toEqual([CSP_REPORT_PATH]);
    // `report-to` names a group the companion header defines; one without the other reports nowhere.
    expect(policy.get("report-to")).toEqual(["csp"]);
    expect(reportingEndpointsHeader()).toBe(`csp="${CSP_REPORT_PATH}"`);
  });

  it("lets a form reach Stripe's hosted pages", () => {
    // Paying from /ready and tipping from /recap are real form submits to a
    // Server Action that answers 303 to checkout.stripe.com, and browsers have
    // disagreed about whether form-action is re-checked across that redirect.
    const formAction = directives(enforcedPolicy(base)).get("form-action") ?? [];
    expect(formAction).toContain("'self'");
    expect(formAction).toContain("https://checkout.stripe.com");
    expect(formAction).toContain("https://billing.stripe.com");
    expect(formAction).toContain("https://connect.stripe.com");
  });

  it("frames the app's own pages, for the staff embed preview", () => {
    // frame-src does not fall back to default-src once it is set.
    expect(directives(enforcedPolicy(base)).get("frame-src")).toContain("'self'");
  });

  it("frames OpenStreetMap's export embed URL", () => {
    const frameSrc = directives(enforcedPolicy(base)).get("frame-src") ?? [];
    expect(frameSrc).toContain("https://www.openstreetmap.org");
    expect(frameSrc).not.toContain("https://maps.google.com");
  });

  it("keeps eval out of production and allows it in development", () => {
    // React uses eval in development to rebuild server stacks in the browser.
    expect(enforcedPolicy(base)).not.toContain("'unsafe-eval'");
    expect(enforcedPolicy({ ...base, development: true })).toContain("'unsafe-eval'");
  });

  it("does not let Stripe be reached from the browser at all", () => {
    // Every Stripe call is a server-side fetch and Stripe.js is never loaded.
    expect(directives(enforcedPolicy(base)).get("connect-src")).not.toContain(
      "https://api.stripe.com",
    );
  });

  it("lets the maps fetch Esri's vector labels only when a key is configured", () => {
    const withKey = directives(enforcedPolicy({ ...base, vectorLabels: true })).get("connect-src");
    expect(withKey).toEqual(expect.arrayContaining([...VECTOR_LABEL_HOSTS]));
    const withoutKey = directives(enforcedPolicy(base)).get("connect-src") ?? [];
    for (const host of VECTOR_LABEL_HOSTS) expect(withoutKey).not.toContain(host);
    // The style's sprites.
    expect(withKey).toContain("https://cdn.arcgis.com");
  });

  describe("CloudWatch RUM's per-region hosts", () => {
    it("names the data plane and both credential hops", () => {
      const connect = directives(
        enforcedPolicy({
          ...base,
          rumRegion: "eu-central-1",
          rumIdentityPoolId: "eu-central-1:00000000-0000-0000-0000-000000000000",
        }),
      ).get("connect-src");
      expect(connect).toContain("https://dataplane.rum.eu-central-1.amazonaws.com");
      // Passing both an identity pool and a guest role selects aws-rum-web's
      // Cognito-then-STS flow, so the STS host is live and easy to miss.
      expect(connect).toContain("https://cognito-identity.eu-central-1.amazonaws.com");
      expect(connect).toContain("https://sts.eu-central-1.amazonaws.com");
    });

    it("takes the credential hops' region from the identity pool, as the SDK does", () => {
      // aws-rum-web addresses Cognito and STS at `identityPoolId.split(":")[0]`, never the region argument.
      const connect = directives(
        enforcedPolicy({
          ...base,
          rumRegion: "us-east-2",
          rumIdentityPoolId: "us-east-1:00000000-0000-0000-0000-000000000000",
        }),
      ).get("connect-src");
      expect(connect).toContain("https://dataplane.rum.us-east-2.amazonaws.com");
      expect(connect).toContain("https://cognito-identity.us-east-1.amazonaws.com");
      expect(connect).toContain("https://sts.us-east-1.amazonaws.com");
      expect(connect).not.toContain("https://cognito-identity.us-east-2.amazonaws.com");
    });

    it("keeps the credential hops when the region variable is unusable", () => {
      const connect = directives(
        enforcedPolicy({
          ...base,
          rumRegion: null,
          rumIdentityPoolId: "us-east-1:00000000-0000-0000-0000-000000000000",
        }),
      ).get("connect-src");
      expect(connect).toContain("https://cognito-identity.us-east-1.amazonaws.com");
      expect(connect).toContain("https://sts.us-east-1.amazonaws.com");
    });

    it("names none of them when RUM is not configured", () => {
      // An exact list, so a host added without a reason fails here too.
      expect(directives(enforcedPolicy(base)).get("connect-src")).toEqual([
        "'self'",
        "https://va.vercel-scripts.com",
        "https://*.ingest.sentry.io",
        "https://*.ingest.us.sentry.io",
      ]);
    });

    it("refuses a region that is not a region", () => {
      // The value is interpolated straight into a header, so a malformed one
      // must not be able to introduce a second source or a second directive.
      const injected = enforcedPolicy({
        ...base,
        rumRegion: "eu-west-1; script-src *",
      });
      // A rejected region contributes nothing, so the policy equals the unconfigured one.
      expect(injected).toEqual(enforcedPolicy(base));
    });

    it("refuses an identity pool whose prefix is not a region", () => {
      const injected = enforcedPolicy({
        ...base,
        rumIdentityPoolId: "eu-west-1; script-src *:abc",
      });
      expect(injected).toEqual(enforcedPolicy(base));
    });
  });

  describe("the third-party script", () => {
    it("grants Meta's SDK only on the WhatsApp settings route", () => {
      // The only third-party script the product loads. It has no business
      // being loadable on the page where a diver pays.
      const off = directives(enforcedPolicy(base));
      expect(off.get("script-src")).not.toContain("https://connect.facebook.net");
      expect(off.get("connect-src")).not.toContain("https://graph.facebook.com");
      expect(off.get("frame-src")).not.toContain("https://www.facebook.com");

      const on = directives(enforcedPolicy({ ...base, metaSignup: true }));
      expect(on.get("script-src")).toContain("https://connect.facebook.net");
      expect(on.get("connect-src")).toContain("https://graph.facebook.com");
      expect(on.get("frame-src")).toContain("https://www.facebook.com");
    });
  });

  it("allows the image sources the app really uses", () => {
    const imgSrc = directives(enforcedPolicy(base)).get("img-src") ?? [];
    expect(imgSrc).toContain("'self'");
    // globals.css sets a background-image from a data: URI, which CSS resolves
    // against img-src rather than style-src.
    expect(imgSrc).toContain("data:");
    // `https://*.s3.*.amazonaws.com` is a source expression every browser drops.
    expect(imgSrc).toContain("https://*.s3.amazonaws.com");
    expect(imgSrc).toContain("https://*.cloudfront.net");
    // The route maps' reachability read.
    expect(MAP_REACHABILITY_PROBES.map((probe) => new URL(probe).origin)).toEqual([
      "https://server.arcgisonline.com",
    ]);
    // The shared basemap's tiles (src/lib/sites/basemap.ts).
    expect(imgSrc).toContain("https://server.arcgisonline.com");
    expect(imgSrc).not.toContain("https://*.basemaps.cartocdn.com");
    expect(imgSrc).not.toContain("https://*.tile.openstreetmap.org");
    for (const probe of [...MAP_REACHABILITY_PROBES, ...ARRIVAL_MAP_PROBES]) {
      expect(imgSrc).toContain(probe);
    }
  });
});

/**
 * A CSP host source may wildcard only the leftmost label; a browser silently drops
 * `a.*.example.com` whole, blocking the hosts it was meant to admit.
 */
describe("every source is a legal source expression", () => {
  const policies = [
    ["default options", enforcedPolicy(base)],
    ["embed", enforcedPolicy({ denyFraming: false })],
    ["every option on", enforcedPolicy({ ...base, ...everyOption })],
  ] as const;

  it.each(policies)("%s: wildcards only ever the leftmost label", (_name, policy) => {
    for (const [directive, sources] of directives(policy)) {
      for (const source of sources) {
        if (!source.includes("*")) continue;
        expect(
          source,
          `${directive} carries "${source}", whose wildcard is not the leftmost label — browsers drop the whole source`,
        ).toMatch(/^(?:[a-z]+:\/\/)?\*(?:\.[^*]+)?$/);
      }
    }
  });

  it.each(policies)("%s: no source can smuggle a second source or directive", (_name, policy) => {
    for (const [, sources] of directives(policy)) {
      for (const source of sources) {
        expect(source).not.toContain(";");
        expect(source).not.toContain(",");
        // `\s`, not `trim()`: an internal CR or LF splits a header and passes `trim()`.
        expect(source).not.toMatch(/\s/);
      }
    }
  });

  it("admits the regional bucket host the storage adapter actually writes to", () => {
    const sources = directives(enforcedPolicy({ ...base, mediaRegion: "us-east-1" })).get(
      "img-src",
    );
    expect(sources).toContain("https://*.s3.us-east-1.amazonaws.com");
    // The legacy global endpoint stays admitted; objects written before the
    // regional form still resolve.
    expect(sources).toContain("https://*.s3.amazonaws.com");
  });

  it("adds no bucket host at all when no region is configured", () => {
    const sources = directives(enforcedPolicy(base)).get("img-src") ?? [];
    // The regional form only; the global endpoint needs no region and stays.
    expect(sources.filter((source) => /\.s3\.[a-z]+-[a-z]+-\d\./.test(source))).toEqual([]);
  });

  it("refuses a region that is not a plain AWS region label", () => {
    // JavaScript's `$` without `m` is end of input; ported to Python or Ruby, `"us-east-1\n"` would match.
    for (const region of [
      "us-east-1 https://evil.example",
      "*",
      "; script-src *",
      "US-EAST-1",
      "us-east-1\nscript-src *",
      "us-east-1\r\nX-Injected: 1",
      " us-east-1",
    ]) {
      expect(enforcedPolicy({ ...base, mediaRegion: region })).toEqual(enforcedPolicy(base));
    }
  });

  /** On a domain DiveDay owns, `https://*.cloudfront.net` covers none of the media. */
  it("admits the media origin the stack actually configured", () => {
    const sources =
      directives(enforcedPolicy({ ...base, mediaPublicUrlBase: "https://media.dive.day" })).get(
        "img-src",
      ) ?? [];
    expect(sources).toContain("https://media.dive.day");
  });

  it("does not repeat an origin a wildcard above already covers", () => {
    for (const value of [
      "https://d111111abcdef8.cloudfront.net",
      "https://diveday-media.s3.amazonaws.com",
    ]) {
      expect(enforcedPolicy({ ...base, mediaPublicUrlBase: value })).toEqual(enforcedPolicy(base));
    }
  });

  /**
   * The regional bucket endpoint (the pre-verification fallback) is not covered by
   * `https://*.s3.amazonaws.com`, and `mediaRegionalImageHosts` is gated on a different variable.
   */
  it("keeps the regional bucket endpoint, which no wildcard covers", () => {
    const sources =
      directives(
        enforcedPolicy({
          ...base,
          mediaRegion: null,
          mediaPublicUrlBase: "https://diveday-media.s3.us-east-2.amazonaws.com",
        }),
      ).get("img-src") ?? [];
    expect(sources).toContain("https://diveday-media.s3.us-east-2.amazonaws.com");
  });

  it("refuses a media base that is not a plain https origin", () => {
    // Interpolated into a header, so a value that could add a source contributes nothing; `http:` is a downgrade.
    for (const value of [
      "http://media.dive.day",
      "media.dive.day",
      "https://media.dive.day https://evil.example",
      "https://media.dive.day; script-src *",
      "*",
      "",
      "   ",
      "not a url",
    ]) {
      expect(enforcedPolicy({ ...base, mediaPublicUrlBase: value })).toEqual(enforcedPolicy(base));
    }
  });
});
