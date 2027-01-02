import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SES_REGION } from "../config/aws-regions.mjs";
import { contextValue, runPostDeployWizard } from "./post-deploy-wizard.mjs";
import { SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";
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

describe("post-deploy wizard", () => {
  it("honors CDK context values", () => {
    expect(
      contextValue(["--context", "sesEmailDomain=ses.example.com"], "sesEmailDomain", "x"),
    ).toBe("ses.example.com");
    expect(
      contextValue(
        ["-c", "sesEmailDomain=ses.example.com"],
        "sesMailFromDomain",
        "mail.ses.example.com",
      ),
    ).toBe("mail.ses.example.com");
  });

  it("forwards --resync-vercel to both the Vercel check and the Vercel push", async () => {
    const commands = [];
    await runPostDeployWizard({
      committed: {},
      ask: async (question) => (question.includes("Vercel Production environment") ? "yes" : "no"),
      cdkArguments: [],
      credentialsDocument: "AWS_ACCESS_KEY_ID=deployer-id\n",
      syncEnvironment: {},
      resyncVercel: true,
      execute: (_command, arguments_) => {
        commands.push(arguments_);
        return "UPDATE";
      },
      log: () => {},
    });
    const vercel = commands.filter((arguments_) =>
      String(arguments_[0]).includes("import-vercel-env.mjs"),
    );
    expect(vercel).toHaveLength(2);
    for (const arguments_ of vercel) expect(arguments_).toContain("--resync");
    expect(vercel[0]).toContain("--check");
  });

  it("runs only the selected handoffs and derives SES DNS records from AWS", async () => {
    const answers = ["yes", "yes", "y", "no", "no", "yes", "yes"];
    const commands = [];
    await wizard({
      ask: async () => answers.shift() ?? "no",
      cdkArguments: ["--context", "sesEmailDomain=ses.example.com"],
      credentialsDocument: "AWS_ACCESS_KEY_ID=deployer-id\n",
      // Deliberately *not* the SES region: both the get-email-identity call and
      // the MAIL FROM MX below must name where the identity actually lives, and
      // a session whose default region happens to match would prove neither.
      syncEnvironment: { AWS_DEFAULT_REGION: "us-west-2" },
      execute: (command, arguments_, options) => {
        commands.push({ command, arguments_, options });
        if (command === "aws") return JSON.stringify(["first", "second", "third"]);
        return "";
      },
      log: () => {},
    });

    expect(commands.map(({ command, arguments_ }) => [command, arguments_])).toEqual([
      [process.execPath, [expect.stringContaining("sync-aws-profiles.mjs")]],
      [
        process.execPath,
        [expect.stringContaining("import-vercel-env.mjs"), ".env.vercel", "production"],
      ],
      [process.execPath, [expect.stringContaining("sync-github-secrets.mjs"), ".env.github"]],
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
      ["pnpm", [...VERCEL_COMMAND, "dns", "ls", "dive.day", "--limit", "100"]],
      [
        "pnpm",
        [
          ...VERCEL_COMMAND,
          "dns",
          "add",
          "dive.day",
          "first._domainkey.ses.example.com",
          "CNAME",
          "first.dkim.amazonses.com",
        ],
      ],
      [
        "pnpm",
        [
          ...VERCEL_COMMAND,
          "dns",
          "add",
          "dive.day",
          "second._domainkey.ses.example.com",
          "CNAME",
          "second.dkim.amazonses.com",
        ],
      ],
      [
        "pnpm",
        [
          ...VERCEL_COMMAND,
          "dns",
          "add",
          "dive.day",
          "third._domainkey.ses.example.com",
          "CNAME",
          "third.dkim.amazonses.com",
        ],
      ],
      [
        "pnpm",
        [
          ...VERCEL_COMMAND,
          "dns",
          "add",
          "dive.day",
          "mail.ses.example.com",
          "MX",
          `feedback-smtp.${SES_REGION}.amazonses.com`,
          "10",
        ],
      ],
      [
        "pnpm",
        [
          ...VERCEL_COMMAND,
          "dns",
          "add",
          "dive.day",
          "mail.ses.example.com",
          "TXT",
          "v=spf1 include:amazonses.com ~all",
        ],
      ],
      ["pnpm", [...VERCEL_COMMAND, "--prod", "--archive=tgz"]],
    ]);
  });

  it("passes --yes to the Vercel deploy only when unattended", async () => {
    // The CLI refuses to deploy without an interactive confirmation, so the
    // real 2026-08-12 CI deploy failed here *after* the stack had already
    // updated. A workstation run keeps the CLI's own prompt.
    const vercelDeploy = async (ciUnattended) => {
      const commands = [];
      await wizard({
        ask: async () => "yes",
        ciUnattended,
        cdkArguments: [],
        credentialsDocument: "",
        syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2" },
        execute: (command, arguments_) => {
          commands.push({ command, arguments_ });
          if (command === "aws") return JSON.stringify([]);
          return "";
        },
        log: () => {},
      });
      return commands.find(
        ({ command, arguments_ }) =>
          command === "pnpm" && arguments_[1] === VERCEL_CLI && arguments_[2] === "--prod",
      );
    };

    expect((await vercelDeploy(true)).arguments_).toEqual([
      ...VERCEL_COMMAND,
      "--prod",
      "--archive=tgz",
      "--yes",
    ]);
    expect((await vercelDeploy(false)).arguments_).toEqual([
      ...VERCEL_COMMAND,
      "--prod",
      "--archive=tgz",
    ]);
  });

  it("keeps the Vercel production deploy last even when DNS is skipped", async () => {
    const answers = ["no", "no", "no", "no", "no", "no", "yes"];
    const commands = [];
    await wizard({
      ask: async () => answers.shift() ?? "no",
      cdkArguments: [],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        return "";
      },
      log: () => {},
    });

    expect(commands).toEqual([
      { command: "pnpm", arguments_: [...VERCEL_COMMAND, "--prod", "--archive=tgz"] },
    ]);
  });

  it("does not ask about handoffs that are already current", async () => {
    const questions = [];
    const commands = [];
    await runPostDeployWizard({
      committed: {},
      ask: async (question) => {
        questions.push(question);
        return "no";
      },
      checkUpdates: {
        awsProfiles: false,
        vercelEnvironment: false,
        githubSecrets: false,
        cdkVariables: false,
        githubEnvironment: false,
        sesDns: false,
      },
      cdkArguments: [],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2" },
      execute: (command, arguments_) => {
        commands.push({ command, arguments_ });
        return "";
      },
      log: () => {},
    });

    expect(questions).toEqual(["Deploy the linked Vercel project to Production? [y/N] "]);
    expect(commands).toEqual([]);
  });

  it("syncs the infra-deploy environment only on a workstation, never in CI", async () => {
    // The CI path skips this outright: it would have the deploy job rewrite
    // the very approval gate it is running inside, add the CI PAT's owner as
    // required reviewer, and need repo Administration:write to do it (a real
    // 403 on 2026-08-12, ADR 20260812-env-sync-is-workstation-only).
    const environmentSync = async (ciUnattended) => {
      const commands = [];
      await wizard({
        ask: async () => "yes",
        ciUnattended,
        cdkArguments: [],
        credentialsDocument: "",
        syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2" },
        execute: (command, arguments_) => {
          commands.push({ command, arguments_ });
          if (command === "aws") return JSON.stringify([]);
          return "";
        },
        log: () => {},
      });
      return commands.some(({ arguments_ }) =>
        arguments_.some(
          (argument) =>
            typeof argument === "string" && argument.includes("sync-github-cdk-ci-environment.mjs"),
        ),
      );
    };

    expect(await environmentSync(true)).toBe(false);
    expect(await environmentSync(false)).toBe(true);
  });

  it("reads the CDK CI role ARNs from the stack outputs and pipes them to the sync script", async () => {
    const answers = ["no", "no", "no", "yes", "no", "no", "no"];
    const commands = [];
    await wizard({
      ask: async () => answers.shift() ?? "no",
      cdkArguments: [],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2" },
      execute: (command, arguments_, options) => {
        commands.push({ command, arguments_, options });
        if (command === "aws") {
          return JSON.stringify([
            { OutputKey: "GitHubActionsCdkDiffRoleArn", OutputValue: "arn:aws:iam::111:role/diff" },
            {
              OutputKey: "GitHubActionsCdkDeployRoleArn",
              OutputValue: "arn:aws:iam::111:role/deploy",
            },
            {
              OutputKey: "GitHubActionsMainDeployRoleArn",
              OutputValue: "arn:aws:iam::111:role/main-deploy",
            },
            { OutputKey: "PostDeployWizard", OutputValue: "unrelated" },
          ]);
        }
        return "";
      },
      log: () => {},
    });

    expect(commands).toEqual([
      {
        command: "aws",
        arguments_: [
          "cloudformation",
          "describe-stacks",
          "--stack-name",
          "diveday-infra",
          "--query",
          "Stacks[0].Outputs",
          "--output",
          "json",
        ],
        options: {
          encoding: "utf8",
          env: { AWS_DEFAULT_REGION: "us-east-2" },
          timeoutMs: SUBPROCESS_TIMEOUTS.awsApi,
        },
      },
      {
        command: process.execPath,
        arguments_: [expect.stringContaining("sync-github-cdk-ci-vars.mjs")],
        options: {
          stdio: ["pipe", "inherit", "inherit"],
          timeoutMs: SUBPROCESS_TIMEOUTS.wizardStep,
          input:
            "AWS_CDK_DIFF_ROLE_ARN=arn:aws:iam::111:role/diff\nAWS_CDK_DEPLOY_ROLE_ARN=arn:aws:iam::111:role/deploy\nAWS_MAIN_DEPLOY_ROLE_ARN=arn:aws:iam::111:role/main-deploy",
        },
      },
    ]);
  });

  it("bounds every step it runs -- a yes answered by a wedge is the worst shape this script can take", async () => {
    // This wizard runs *after* a successful deploy, so a step that never comes
    // back leaves infrastructure changed and the hand-off half-applied, with
    // nothing on screen naming the step that is stuck. That is the failure a
    // cloud runner hit on `pnpm check:repo` on 2026-08-14; the answer here is
    // that no step may be unbounded, not that a particular ceiling is right.
    const commands = [];
    await wizard({
      ask: async () => "yes",
      cdkArguments: [],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2" },
      execute: (command, arguments_, options) => {
        commands.push({ command, arguments_, options });
        return command === "aws" ? "[]" : "";
      },
      log: () => {},
    });

    expect(commands.length).toBeGreaterThan(0);
    const bounds = new Set(Object.values(SUBPROCESS_TIMEOUTS));
    for (const { command, arguments_, options } of commands) {
      expect(
        bounds.has(options?.timeoutMs),
        `${command} ${arguments_.join(" ")} runs with no bound from SUBPROCESS_TIMEOUTS`,
      ).toBe(true);
    }
  });

  it("creates the infra-deploy GitHub Environment when asked", async () => {
    const answers = ["no", "no", "no", "no", "yes", "no", "no"];
    const commands = [];
    await wizard({
      ask: async () => answers.shift() ?? "no",
      cdkArguments: [],
      credentialsDocument: "",
      syncEnvironment: { AWS_DEFAULT_REGION: "us-east-2" },
      execute: (command, arguments_, options) => {
        commands.push({ command, arguments_, options });
        return "";
      },
      log: () => {},
    });

    expect(commands).toEqual([
      {
        command: process.execPath,
        arguments_: [expect.stringContaining("sync-github-cdk-ci-environment.mjs")],
        options: { stdio: "inherit", timeoutMs: SUBPROCESS_TIMEOUTS.wizardStep },
      },
    ]);
  });
});

// The wizard's CI credentials arrive as job env from `.github/workflows/infra.yml`,
// and GitHub resolves an absent secret to "" with no warning, so an empty one used
// to reach `gh`/`vercel` and fail there as an unattributed authentication error --
// after `cdk deploy` had already updated the stack (run 31564090783, 2026-08-12).
// The deploy job now refuses first. These assertions are about that refusal staying
// in step with the credentials it covers: a fifth credential added to the wizard's
// env, or the pre-flight sliding below the AWS credentials step, is exactly the
// drift that made the original incident unreadable.
describe("the deploy job's credential pre-flight", () => {
  const workflow = readFileSync(
    fileURLToPath(new URL("../.github/workflows/infra.yml", import.meta.url)),
    "utf8",
  );
  const deployJob = workflow.slice(workflow.indexOf("\n  deploy:\n"));
  const preFlight = deployJob.slice(
    deployJob.indexOf("- name: Confirm post-deploy credentials are set"),
  );

  it("checks every credential the wizard's deploy step is handed", () => {
    const wizardStep = deployJob.slice(
      deployJob.indexOf("- run: pnpm infra:deploy"),
      deployJob.length,
    );
    const wizardEnvironment = wizardStep.matchAll(/^ +(\w+): \$\{\{ secrets\.(\w+) \}\}$/gm);
    const handed = [...wizardEnvironment].map(([, variable, secret]) => {
      // The names are identical on both sides of the colon on purpose -- that
      // is what stops the workflow's lookup and the stored secret drifting.
      expect(secret).toBe(variable);
      return variable;
    });

    expect(handed).toEqual(["GH_TOKEN", "VERCEL_TOKEN", "VERCEL_ORG_ID", "VERCEL_PROJECT_ID"]);
    const checked = [...preFlight.matchAll(/^ +require (\w+) "\$\1"/gm)].map(([, name]) => name);
    expect(checked.slice(0, handed.length)).toEqual(handed);
    expect(checked).toEqual(handed);
    expect(deployJob).not.toContain("NEON_API_KEY");
    expect(deployJob).not.toContain("provision-database-dump-connection");
    expect(deployJob).not.toContain("aws codebuild start-build");
  });

  it("names both the empty variable and the manual action that supplies it", () => {
    // Naming the variable is what tells a name mismatch apart from a setup step
    // nobody has done; naming the manual action is what makes the second one
    // actionable without reading this workflow.
    expect(preFlight).toContain("$1 resolved to the empty string");
    expect(preFlight).toContain("environment setting named $1");
    expect(preFlight).toContain("ci-github-admin-token");
    expect(preFlight).toContain("ci-vercel-deploy-token");
    expect(preFlight).not.toContain("neon-dump-provisioning-credentials");
    expect(preFlight).toContain("docs/engineering/manual-actions.md");
  });

  it("refuses before the job touches AWS at all", () => {
    // Above `configure-aws-credentials`, not merely above `pnpm infra:deploy`:
    // an unfinished setup should leave nothing half-deployed. It also exits
    // non-zero rather than skipping a step, which ADR 20260811-ci-deploy-full-wizard
    // rejects.
    const preFlightAt = deployJob.indexOf("- name: Confirm post-deploy credentials are set");
    const awsCredentialsAt = deployJob.indexOf("aws-actions/configure-aws-credentials");
    expect(preFlightAt).toBeGreaterThan(-1);
    expect(preFlightAt).toBeLessThan(awsCredentialsAt);
    expect(preFlight).toContain("exit 1");
  });
});
