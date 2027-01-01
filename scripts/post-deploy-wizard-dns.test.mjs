// The wizard's SES DNS step: what it reads, what it adds, and what it refuses to add on a zone it could not read.

import { describe, expect, it } from "vitest";
import { SES_REGION } from "../config/aws-regions.mjs";
import { committedContext, runPostDeployWizard } from "./post-deploy-wizard.mjs";
import { VERCEL_CLI, VERCEL_COMMAND } from "./vercel-cli.mjs";

const allHandoffsNeedUpdate = {
  awsProfiles: true,
  vercelEnvironment: true,
  githubSecrets: true,
  cdkVariables: true,
  githubEnvironment: true,
  sesDns: true,
};

// `committed: {}` unless a test says otherwise, so no test reads what this
// checkout happens to commit in cdk.json.
const wizard = (options) =>
  runPostDeployWizard({ checkUpdates: allHandoffsNeedUpdate, committed: {}, ...options });

describe("the wizard's SES DNS records", () => {
  it("checks DNS before asking and omits the question when every record exists", async () => {
    const questions = [];
    const commands = [];
    await runPostDeployWizard({
      committed: {},
      ask: async (question) => {
        questions.push(question);
        return "no";
      },
      checkUpdates: {
        awsProfiles: true,
        vercelEnvironment: true,
        githubSecrets: true,
        cdkVariables: true,
        githubEnvironment: true,
      },
      cdkArguments: ["--context", "sesEmailDomain=ses.example.com"],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2", VERCEL_ORG_ID: "team_123" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        if (command === "aws") return JSON.stringify(["first"]);
        if (arguments_[2] === "dns" && arguments_[3] === "ls") {
          return [
            "rec_1 first._domainkey.ses.example.com CNAME first.dkim.amazonses.com. 3600",
            `rec_2 mail.ses.example.com MX 10 feedback-smtp.${SES_REGION}.amazonses.com. 3600`,
            "rec_3 mail.ses.example.com TXT v=spf1 include:amazonses.com ~all 3600",
          ].join("\n");
        }
        return "";
      },
      log: () => {},
    });

    expect(questions).not.toContain("Add the SES DNS records through Vercel DNS? [y/N] ");
    expect(commands.map(({ command, arguments_ }) => [command, arguments_])).toEqual([
      [
        "aws",
        [
          "sesv2",
          "get-email-identity",
          // The identity is in the email stack's region, not the session's
          // default one (ADR 20260910-one-region-in-us-east-2). Without
          // this the call answers NotFoundException and the whole DNS step
          // reads as "the identity was never created".
          "--region",
          SES_REGION,
          "--email-identity",
          "ses.example.com",
          "--query",
          "DkimAttributes.Tokens",
          "--output",
          "json",
        ],
      ],
      [
        "pnpm",
        [...VERCEL_COMMAND, "dns", "ls", "dive.day", "--limit", "100", "--scope", "team_123"],
      ],
    ]);
  });

  it("refuses to add a second MAIL FROM MX beside another region's", async () => {
    const logs = [];
    const commands = [];
    await runPostDeployWizard({
      committed: {},
      ask: async (question) =>
        question === "Add the SES DNS records through Vercel DNS? [y/N] " ? "yes" : "no",
      checkUpdates: {
        awsProfiles: true,
        vercelEnvironment: true,
        githubSecrets: true,
        cdkVariables: true,
        githubEnvironment: true,
      },
      cdkArguments: ["--context", "sesEmailDomain=ses.example.com"],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-west-2" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        if (command === "aws") return JSON.stringify(["first"]);
        if (arguments_[2] === "dns" && arguments_[3] === "ls") {
          // The zone as a previous region left it: DKIM and SPF already right,
          // and one stale MX pointing at the region the identity moved out of.
          return [
            "rec_1 first._domainkey.ses.example.com CNAME first.dkim.amazonses.com. 3600",
            "rec_2 mail.ses.example.com MX 10 feedback-smtp.eu-west-1.amazonses.com. 3600",
            "rec_3 mail.ses.example.com TXT v=spf1 include:amazonses.com ~all 3600",
          ].join("\n");
        }
        return "";
      },
      log: (line) => logs.push(line),
    });

    // SES refuses the whole MAIL FROM setup when the subdomain carries several
    // MX records, and reports it Pending for up to 72 hours before saying so --
    // while mail sends normally on the shared envelope. Adding beside the stale
    // one is therefore worse than not adding at all.
    const added = commands.filter(({ arguments_ }) => arguments_[3] === "add");
    expect(added).toEqual([]);
    expect(logs.join("\n")).toContain("rec_2 mail.ses.example.com MX 10");
    expect(logs.join("\n")).toContain(`${VERCEL_CLI} dns rm`);
  });

  it("passes the Vercel org scope to SES DNS checks and additions", async () => {
    const answers = ["no", "no", "no", "no", "no", "yes", "no"];
    const commands = [];
    await runPostDeployWizard({
      committed: {},
      ask: async () => answers.shift() ?? "no",
      checkUpdates: {
        awsProfiles: true,
        vercelEnvironment: true,
        githubSecrets: true,
        cdkVariables: true,
        githubEnvironment: true,
      },
      cdkArguments: ["--context", "sesEmailDomain=ses.example.com"],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2", VERCEL_ORG_ID: "team_123" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        if (command === "aws") return JSON.stringify(["first"]);
        return "";
      },
      log: () => {},
    });

    const dnsCommands = commands.filter(
      ({ command, arguments_ }) => command === "pnpm" && arguments_[2] === "dns",
    );
    expect(dnsCommands[0].arguments_).toEqual([
      ...VERCEL_COMMAND,
      "dns",
      "ls",
      "dive.day",
      "--limit",
      "100",
      "--scope",
      "team_123",
    ]);
    expect(dnsCommands.slice(1)).toHaveLength(3);
    expect(
      dnsCommands
        .slice(1)
        .every(({ arguments_ }) => arguments_.slice(-2).join(" ") === "--scope team_123"),
    ).toBe(true);
  });

  it("omits the scope for a personal-account org id, which the Vercel CLI refuses", async () => {
    // `vercel dns` exits non-zero on `--scope <personal account>` ("You cannot
    // set your Personal Account as the scope."), which on 2026-09-08 failed the
    // Infra workflow after the stack had already deployed. A personal account
    // is the scope an unscoped call already resolves to, so the fix is to send
    // no scope rather than a rejected one.
    const answers = ["no", "no", "no", "no", "no", "yes", "no"];
    const commands = [];
    await runPostDeployWizard({
      committed: {},
      ask: async () => answers.shift() ?? "no",
      checkUpdates: {
        awsProfiles: true,
        vercelEnvironment: true,
        githubSecrets: true,
        cdkVariables: true,
        githubEnvironment: true,
      },
      cdkArguments: ["--context", "sesEmailDomain=ses.example.com"],
      credentialsDocument: "",
      syncEnvironment: {
        AWS_DEFAULT_REGION: "us-east-2",
        VERCEL_ORG_ID: "sHqSY0BvVUqYNlLGH1WjeXAe",
      },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        if (command === "aws") return JSON.stringify(["first"]);
        return "";
      },
      log: () => {},
    });

    const dnsCommands = commands.filter(
      ({ command, arguments_ }) => command === "pnpm" && arguments_[2] === "dns",
    );
    expect(dnsCommands).toHaveLength(4);
    expect(dnsCommands[0].arguments_).toEqual([
      ...VERCEL_COMMAND,
      "dns",
      "ls",
      "dive.day",
      "--limit",
      "100",
    ]);
    expect(dnsCommands.every(({ arguments_ }) => !arguments_.includes("--scope"))).toBe(true);
  });

  it("skips a Vercel DNS record already present by name, type, and value", async () => {
    const answers = ["no", "no", "no", "no", "no", "yes", "no"];
    const commands = [];
    await wizard({
      ask: async () => answers.shift() ?? "no",
      cdkArguments: ["--context", "sesEmailDomain=ses.example.com"],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        if (command === "aws") return JSON.stringify(["first"]);
        if (arguments_[2] === "dns" && arguments_[3] === "ls") {
          return "rec_1  first._domainkey.ses.example.com  CNAME  first.dkim.amazonses.com  3600\n";
        }
        return "";
      },
      log: () => {},
    });

    const dnsAdds = commands.filter(
      ({ command, arguments_ }) =>
        command === "pnpm" && arguments_[2] === "dns" && arguments_[3] === "add",
    );
    expect(dnsAdds).toHaveLength(2);
    expect(dnsAdds.map(({ arguments_ }) => arguments_[6])).toEqual(["MX", "TXT"]);
  });

  it("does not treat a superset domain as a match for an existing DNS record", async () => {
    const answers = ["no", "no", "no", "no", "no", "yes", "no"];
    const commands = [];
    await wizard({
      ask: async () => answers.shift() ?? "no",
      cdkArguments: ["--context", "sesEmailDomain=ses.example.com"],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        if (command === "aws") return JSON.stringify(["first"]);
        if (arguments_[2] === "dns" && arguments_[3] === "ls") {
          // A decoy record whose name is a superset of the real one, and
          // whose value shares a prefix -- a raw `.includes()` would wrongly
          // treat this as the same record.
          return "rec_9  first._domainkey.ses.example.com.evil.com  CNAME  first.dkim.amazonses.com.evil.com  3600\n";
        }
        return "";
      },
      log: () => {},
    });

    const dnsAdds = commands.filter(
      ({ command, arguments_ }) =>
        command === "pnpm" && arguments_[2] === "dns" && arguments_[3] === "add",
    );
    expect(dnsAdds).toHaveLength(3);
  });

  /**
   * **DMARC is the one SES record no provider hands you**, so it is the one the
   * wizard was never built to publish: SES issues the DKIM tokens and the MAIL
   * FROM pair, and the record that decides how every message is *judged* was
   * left to a manual action nobody is prompted by (issue #1654).
   */
  it("publishes the sending subdomain's DMARC record when it has somewhere to send the reports", async () => {
    const commands = [];
    await wizard({
      ask: async (question) => (/SES DNS/.test(question) ? "yes" : "no"),
      cdkArguments: [
        "--context",
        "sesEmailDomain=ses.example.com",
        "--context",
        "dmarcReportEmail=dmarc@example.com",
      ],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2", VERCEL_DNS_ZONE: "example.com" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        if (command === "aws") return JSON.stringify(["first"]);
        return "";
      },
      log: () => {},
    });

    const dmarcAdd = commands.find(
      ({ arguments_ }) => arguments_[3] === "add" && arguments_[5] === "_dmarc.ses",
    );
    expect(dmarcAdd?.arguments_).toEqual(
      expect.arrayContaining(["TXT", "v=DMARC1; p=none; rua=mailto:dmarc@example.com"]),
    );
  });

  /**
   * **Two `v=DMARC1` records at one name is worse than none** — a receiver that
   * finds more than one treats the domain as having no policy at all, so an add
   * beside an existing record switches DMARC off in silence. `vercel dns add`
   * has no upsert, and this wizard never deletes.
   */
  it("leaves a DMARC record that is already published alone, whatever its value", async () => {
    const commands = [];
    const messages = [];
    await wizard({
      ask: async (question) => (/SES DNS/.test(question) ? "yes" : "no"),
      cdkArguments: [
        "--context",
        "sesEmailDomain=ses.example.com",
        "--context",
        "dmarcReportEmail=dmarc@example.com",
      ],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2", VERCEL_DNS_ZONE: "example.com" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        if (command === "aws") return JSON.stringify(["first"]);
        if (arguments_[3] === "ls") {
          // A different `rua` from the one configured here: somebody's
          // deliberate choice, not a rival to clear away.
          return "_dmarc.ses TXT v=DMARC1; p=none; rua=mailto:someone@example.com\n";
        }
        return "";
      },
      log: (message) => messages.push(message),
    });

    expect(
      commands.some(({ arguments_ }) => arguments_[3] === "add" && arguments_[5] === "_dmarc.ses"),
    ).toBe(false);
    expect(messages.some((message) => /DMARC: already published/.test(message))).toBe(true);
  });

  /**
   * The `rua` address is a choice rather than a derivation. Reports sent to a
   * mailbox nobody reads are the same as no reports, and worse, they read as
   * done — so an unconfigured address prints the record for a person instead of
   * inventing one.
   */
  it("prints the record rather than inventing an address to send reports to", async () => {
    const commands = [];
    const messages = [];
    await wizard({
      ask: async (question) => (/SES DNS/.test(question) ? "yes" : "no"),
      cdkArguments: ["--context", "sesEmailDomain=ses.example.com"],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2", VERCEL_DNS_ZONE: "example.com" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        if (command === "aws") return JSON.stringify(["first"]);
        return "";
      },
      log: (message) => messages.push(message),
    });

    expect(
      commands.some(({ arguments_ }) => arguments_[3] === "add" && arguments_[5] === "_dmarc.ses"),
    ).toBe(false);
    const printed = messages.find((message) => message.includes("_dmarc.ses"));
    expect(printed).toMatch(/judged with no policy of its own/);
    expect(printed).toMatch(/dmarcReportEmail/);
  });

  /**
   * cdk.json is where the `dmarc-dns` manual action says to set the address,
   * and `cdk` reads it under every deploy. The wizard read only `--context`
   * flags, so the committed value never reached it and the record was never
   * published.
   */
  it("publishes DMARC from the address committed in cdk.json", async () => {
    const commands = [];
    await wizard({
      ask: async (question) => (/SES DNS/.test(question) ? "yes" : "no"),
      cdkArguments: [],
      committed: { sesEmailDomain: "ses.example.com", dmarcReportEmail: "reports@example.com" },
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2", VERCEL_DNS_ZONE: "example.com" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        if (command === "aws") return JSON.stringify(["first"]);
        return "";
      },
      log: () => {},
    });

    const dmarcAdd = commands.find(
      ({ arguments_ }) => arguments_[3] === "add" && arguments_[5] === "_dmarc.ses",
    );
    expect(dmarcAdd?.arguments_).toEqual(
      expect.arrayContaining(["TXT", "v=DMARC1; p=none; rua=mailto:reports@example.com"]),
    );
  });

  it("lets a --context flag override the committed value, as cdk does", async () => {
    const commands = [];
    await wizard({
      ask: async (question) => (/SES DNS/.test(question) ? "yes" : "no"),
      cdkArguments: ["--context", "dmarcReportEmail=flag@example.com"],
      committed: { sesEmailDomain: "ses.example.com", dmarcReportEmail: "reports@example.com" },
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2", VERCEL_DNS_ZONE: "example.com" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        if (command === "aws") return JSON.stringify(["first"]);
        return "";
      },
      log: () => {},
    });

    const dmarcAdd = commands.find(
      ({ arguments_ }) => arguments_[3] === "add" && arguments_[5] === "_dmarc.ses",
    );
    expect(dmarcAdd?.arguments_).toEqual(
      expect.arrayContaining(["TXT", "v=DMARC1; p=none; rua=mailto:flag@example.com"]),
    );
  });

  it("reads the committed context, and nothing from a file it cannot read", () => {
    // A dive.day mailbox: a rua address in the reported domain's own
    // organizational domain needs no authorization record at the destination.
    expect(committedContext().dmarcReportEmail).toMatch(/^[^@\s]+@dive\.day$/);
    expect(committedContext("/nonexistent/cdk.json")).toEqual({});
  });

  // A listing failure is unknown state, not empty state. `vercel dns add` has no
  // upsert, so inferring "empty" from "unreadable" is what would put a second
  // "v=spf1" TXT on the live zone and break SPF for every outbound mail -- the
  // path infra run 34176404605 actually took. Zero adds, and the reason on screen.
  it("adds nothing when it cannot list the existing DNS records", async () => {
    const answers = ["no", "no", "no", "no", "no", "yes", "no"];
    const commands = [];
    const messages = [];
    await wizard({
      ask: async () => answers.shift() ?? "no",
      cdkArguments: ["--context", "sesEmailDomain=ses.example.com"],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2" },
      execute: (command, arguments_) => {
        if (command === "aws") return JSON.stringify(["first"]);
        if (arguments_[2] === "dns" && arguments_[3] === "ls") {
          throw new Error("not authenticated");
        }
        commands.push({ command, arguments_ });
        return "";
      },
      log: (message) => messages.push(message),
    });

    const dnsAdds = commands.filter(
      ({ command, arguments_ }) =>
        command === "pnpm" && arguments_[2] === "dns" && arguments_[3] === "add",
    );
    expect(dnsAdds).toHaveLength(0);
    expect(messages.some((message) => message.includes("Could not list existing"))).toBe(true);
    expect(messages.some((message) => message.includes("not authenticated"))).toBe(true);
    // The trap this inversion has to avoid: emptying `missingRecords` without a
    // flag makes the wizard claim the records are already there, which is a
    // positive statement about a zone it never managed to read.
    expect(messages.some((message) => /already present|nothing added/.test(message))).toBe(false);
  });

  // The sibling of the test above, on the other of the two `readSesDnsPlan()`
  // call sites: this one omits `sesDns` from `checkUpdates`, so the plan is read
  // by the pre-check at the top rather than inside the yes-branch. An unreadable
  // check must leave the question standing -- the runbook's rule for a read-only
  // check that cannot prove its handoff is current.
  it("keeps the SES DNS question visible when the listing cannot be read", async () => {
    const questions = [];
    const messages = [];
    await runPostDeployWizard({
      committed: {},
      ask: async (question) => {
        questions.push(question);
        return "no";
      },
      checkUpdates: {
        awsProfiles: true,
        vercelEnvironment: true,
        githubSecrets: true,
        cdkVariables: true,
        githubEnvironment: true,
      },
      cdkArguments: ["--context", "sesEmailDomain=ses.example.com"],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2", VERCEL_ORG_ID: "team_123" },
      execute: (command, arguments_) => {
        if (command === "aws") return JSON.stringify(["first"]);
        if (arguments_[2] === "dns" && arguments_[3] === "ls") {
          throw new Error("not authenticated");
        }
        return "";
      },
      log: (message) => messages.push(message),
    });

    expect(questions).toContain("Add the SES DNS records through Vercel DNS? [y/N] ");
    expect(messages.some((message) => /already present|skipping its question/.test(message))).toBe(
      false,
    );
  });

  /**
   * **The AWS read runs after `cdk deploy` has already succeeded, so it may not
   * throw** (issue #1525). It used to: `readSesDnsPlan` opened with an
   * `aws sesv2 get-email-identity` inside a `JSON.parse`, and the yes-branch
   * called it outside any `try`.
   *
   * The pre-check is no defence, which is the part worth pinning. Supplying
   * `checkUpdates.sesDns` — the CI path through `infra-deploy.mjs`, and what
   * every other test here does — skips the guarded pre-check entirely, leaving
   * the unguarded call as the only one. So this case answers **yes** with a
   * throwing `aws`, which before this change killed the wizard with a stack
   * trace after the stack was updated and before the remaining handoffs ran.
   */
  it("survives an unreadable SES identity, says why, and finishes the rest", async () => {
    const messages = [];
    const commands = [];
    // Awaited plainly rather than through a matcher: the wizard resolves with
    // nothing, so `.resolves.not.toThrow()` would be doing its work through
    // `.resolves` alone while reading as though the matcher were the point.
    // A rejection fails this test on its own (Sourcery finding on #1563).
    await wizard({
      // Only the two that matter: the SES DNS handoff under test, and the
      // Vercel deploy that follows it — the wizard's deliberately final
      // action, and so the proof that the run carried on past the failure.
      ask: async (question) => (/SES DNS|Deploy the linked/.test(question) ? "yes" : "no"),
      cdkArguments: ["--context", "sesEmailDomain=ses.example.com"],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        if (command === "aws" && arguments_[1] === "get-email-identity") {
          throw new Error("ExpiredToken: the security token included in the request is expired");
        }
        return "";
      },
      log: (message) => messages.push(message),
    });

    // Named, never silent: the reason travels with the refusal.
    expect(messages.some((message) => message.includes("ExpiredToken"))).toBe(true);
    expect(messages.some((message) => message.includes("Could not read the SES DKIM tokens"))).toBe(
      true,
    );
    // And never a positive claim about a zone it failed to read.
    expect(messages.some((message) => /already present|nothing added/.test(message))).toBe(false);
    // Nothing was added on a plan that could not be built.
    expect(
      commands.some(({ arguments_ }) => arguments_[2] === "dns" && arguments_[3] === "add"),
    ).toBe(false);
    // The listing is skipped rather than run and reported over the top of the
    // first failure — one reason, the one that actually happened.
    expect(commands.some(({ arguments_ }) => arguments_[3] === "ls")).toBe(false);
    // The point of not throwing: the handoff after this one still gets to run.
    expect(
      commands.some(
        ({ command, arguments_ }) =>
          command === "pnpm" && arguments_?.[1] === VERCEL_CLI && arguments_?.includes("--prod"),
      ),
    ).toBe(true);
  });

  /**
   * Two ways the read fails *without* throwing where the guard could see it,
   * both from a `sourcery-ai` review of #1563. Each one put the wizard back
   * where it started: dead after `cdk deploy`, or adding records on a plan it
   * had not actually read.
   */
  it.each([
    // `--query DkimAttributes.Tokens` answers `null`, not `[]`, for an identity
    // with no DKIM tokens yet — a fresh account, which is exactly when somebody
    // runs this. `JSON.parse` accepts it and the `.map` after it does not.
    ["an identity with no DKIM tokens", () => "null", /expected a list of DKIM tokens, got null/],
    ["a scalar where a list belongs", () => '"nope"', /got string/],
    // An `Error("")` set the reason to "", which every truthiness check below
    // reads as *readable* — so the zone got listed and records added on a token
    // read that had failed.
    [
      "a failure with an empty message",
      () => {
        throw new Error("");
      },
      /no reason given/,
    ],
  ])("degrades on %s rather than dying after the deploy", async (_name, aws, expected) => {
    const messages = [];
    const commands = [];
    await wizard({
      ask: async (question) => (/SES DNS|Deploy the linked/.test(question) ? "yes" : "no"),
      cdkArguments: ["--context", "sesEmailDomain=ses.example.com"],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        if (command === "aws" && arguments_[1] === "get-email-identity") return aws();
        return "";
      },
      log: (message) => messages.push(message),
    });

    expect(messages.some((message) => expected.test(message))).toBe(true);
    // The one that matters: nothing added on a plan that was never read.
    expect(
      commands.some(({ arguments_ }) => arguments_[2] === "dns" && arguments_[3] === "add"),
    ).toBe(false);
    expect(commands.some(({ arguments_ }) => arguments_[3] === "ls")).toBe(false);
  });
});
