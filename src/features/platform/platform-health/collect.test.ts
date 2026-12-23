import { describe, expect, it, vi } from "vitest";
import { collectPlatformSignals } from "./collect";

const NOW = new Date("2026-12-21T10:37:00Z");
const ENV = {
  HEALTH_GITHUB_TOKEN: "github-test-token",
  HEALTH_SENTRY_TOKEN: "sentry-test-token",
  HEALTH_AWS_ACCESS_KEY_ID: "test-key",
  HEALTH_AWS_SECRET_ACCESS_KEY: "test-secret",
};
const DUMP_DAY = Date.parse("2026-12-14T00:00:00Z") / 86_400_000;

function run(created_at: string, conclusion: string | null = "success", status = "completed") {
  return {
    name: "Nightly",
    path: ".github/workflows/nightly.yml",
    status,
    conclusion,
    created_at,
    html_url: "https://example.test/run",
  };
}
const runs = (...list: ReturnType<typeof run>[]) =>
  Response.json({ total_count: list.length, workflow_runs: list });

type Answer = () => Response | Promise<Response>;
const FINE: Record<string, Answer> = {
  "/actions/workflows/restore-drill.yml/runs": () => runs(run("2026-12-02T07:00:00Z")),
  "/actions/workflows/infra.yml/runs": () => runs(run("2026-12-21T09:00:00Z")),
  "/actions/workflows/7/runs": () => runs(run("2026-12-21T06:00:00Z")),
  "/actions/workflows?": () =>
    Response.json({
      workflows: [{ id: 7, path: ".github/workflows/nightly.yml", state: "active" }],
    }),
  "/actions/runs?status=waiting": () => runs(),
  "/issues?state=open": () => Response.json([]),
  "/dependabot/alerts": () => Response.json([]),
  "sentry.io": () => Response.json([], { headers: { "x-hits": "0" } }),
  "Action=DescribeAlarms": () => new Response("<DescribeAlarmsResult></DescribeAlarmsResult>"),
  "Action=GetMetricStatistics": () =>
    new Response(
      `<GetMetricStatisticsResult><Maximum>${DUMP_DAY}.0</Maximum></GetMetricStatisticsResult>`,
    ),
};

function world(over: Record<string, Answer> = {}) {
  const answers = { ...FINE, ...over };
  return vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    const url = String(input);
    const match = Object.keys(answers).find((part) => url.includes(part));
    if (!match) throw new Error(`unexpected ${url}`);
    return answers[match]();
  });
}
const collect = (over: Record<string, Answer> = {}, env: Record<string, string> = ENV) =>
  collectPlatformSignals({ env, fetcher: world(over), now: NOW });

describe("collectPlatformSignals", () => {
  it("is green across the board when everything is fine, each with its date", async () => {
    const signals = await collect();
    expect(Object.entries(signals).filter(([, signal]) => !signal.ok)).toEqual([]);
    expect(signals.last_dump.asOf).toEqual(new Date("2026-12-14T00:00:00Z"));
    expect(signals.restore_drill.asOf).toEqual(new Date("2026-12-02T07:00:00Z"));
  });

  it("counts what is open", async () => {
    const signals = await collect({
      "Action=DescribeAlarms": () =>
        new Response(
          "<DescribeAlarmsResult><AlarmArn>a</AlarmArn><AlarmArn>b</AlarmArn></DescribeAlarmsResult>",
        ),
      "sentry.io": () => Response.json([{}], { headers: { "x-hits": "240" } }),
      "/actions/runs?status=waiting": () => runs(run("2026-12-19T00:00:00Z", null, "waiting")),
      "/dependabot/alerts": () => Response.json([{ created_at: "2026-12-20T00:00:00Z" }]),
      "/issues?state=open": () =>
        Response.json([
          { title: "Something else", created_at: "2026-12-01T00:00:00Z" },
          { title: "Infra on main is not deployed", created_at: "2026-12-18T00:00:00Z" },
        ]),
      "/actions/workflows/7/runs": () =>
        runs(run("2026-12-21T06:00:00Z", "failure"), run("2026-12-20T06:00:00Z", "failure")),
    });
    const counts = Object.fromEntries(
      Object.entries(signals).map(([id, signal]) => [id, signal.ok ? "ok" : signal.count]),
    );
    expect(counts).toEqual({
      last_dump: "ok",
      restore_drill: "ok",
      cloudwatch_alarms: 2,
      sentry_issues: 240,
      pending_approvals: 1,
      critical_advisories: 1,
      scheduled_workflows: 1,
      infra_drift: 1,
    });
    expect(signals.pending_approvals.asOf).toEqual(new Date("2026-12-19T00:00:00Z"));
  });

  it("is late when the dump, the drill or the infra comparison stopped happening", async () => {
    const signals = await collect({
      "Action=GetMetricStatistics": () =>
        new Response(
          `<GetMetricStatisticsResult><Maximum>${DUMP_DAY - 7}</Maximum><Maximum>${DUMP_DAY + 400}</Maximum></GetMetricStatisticsResult>`,
        ),
      "/actions/workflows/restore-drill.yml/runs": () => runs(run("2026-11-02T07:00:00Z")),
      "/actions/workflows/infra.yml/runs": () => runs(),
    });
    expect(signals.last_dump).toMatchObject({ ok: false, reason: "late" });
    expect(signals.restore_drill).toMatchObject({ ok: false, reason: "late" });
    expect(signals.infra_drift).toMatchObject({ ok: false, reason: "never" });
  });

  it("calls a signal it could not read unreadable, and still reads the rest", async () => {
    const signals = await collect({
      "sentry.io": () => new Response("no", { status: 403 }),
      "Action=DescribeAlarms": () => new Response("<html>a proxy page</html>"),
      "/actions/workflows?": () => {
        throw new Error("timed out");
      },
      "/issues?state=open": () => Response.json({ message: "not a list" }),
    });
    const unreadable = Object.entries(signals)
      .filter(([, signal]) => signal.reason === "unreadable")
      .map(([id, signal]) => [id, signal.ok]);
    expect(unreadable).toEqual([
      ["cloudwatch_alarms", false],
      ["sentry_issues", false],
      ["scheduled_workflows", false],
      ["infra_drift", false],
    ]);
    expect(signals.restore_drill.ok).toBe(true);
  });

  it("says not connected without a credential, and sends none where none is set", async () => {
    const fetcher = world();
    const signals = await collectPlatformSignals({ env: {}, fetcher, now: NOW });
    const unconnected = Object.entries(signals)
      .filter(([, signal]) => signal.reason === "not_connected")
      .map(([id, signal]) => [id, signal.ok]);
    expect(unconnected).toEqual([
      ["last_dump", false],
      ["cloudwatch_alarms", false],
      ["sentry_issues", false],
      ["critical_advisories", false],
    ]);
    for (const [url, init] of fetcher.mock.calls) {
      expect(String(url)).toMatch(/^https:\/\/api\.github\.com\//);
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
    }
  });

  it("gives each service its own credential and nobody else's", async () => {
    const fetcher = world();
    await collectPlatformSignals({ env: ENV, fetcher, now: NOW });
    for (const [url, init] of fetcher.mock.calls) {
      const authorization = new Headers(init?.headers).get("authorization") ?? "";
      const { host } = new URL(String(url));
      if (host === "api.github.com") expect(authorization).toBe("Bearer github-test-token");
      else if (host === "sentry.io") expect(authorization).toBe("Bearer sentry-test-token");
      else {
        expect(host).toBe("monitoring.us-east-1.amazonaws.com");
        expect(authorization).toMatch(
          /^AWS4-HMAC-SHA256 Credential=test-key\/20261221\/us-east-1\/monitoring\/aws4_request/,
        );
        expect(authorization).not.toContain("test-secret");
      }
    }
  });
});
