import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { SCHEDULED_JOBS } from "@/lib/platform/deployment-config";

vi.mock("@/features/platform/log-shipping", () => ({ flushLogs: vi.fn() }));
vi.mock("@/features/platform/platform-health", () => ({ noteCronOk: vi.fn() }));
vi.mock("@/features/platform/sentry-server", () => ({
  sentry: { captureCheckIn: vi.fn(), captureException: vi.fn() },
}));
vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));

const { flushLogs } = await import("@/features/platform/log-shipping");
const { noteCronOk } = await import("@/features/platform/platform-health");
const { sentry } = await import("@/features/platform/sentry-server");
const { log } = await import("@/lib/platform/log");
const { cronRoute } = await import("./cron-route");

const SECRET = "cron-route-secret";

function request(authorization?: string): Request {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers.authorization = authorization;
  return new Request("http://localhost/api/cron/sweeps", { headers });
}

function route(run = vi.fn().mockResolvedValue({ swept: 2 })) {
  return { run, GET: cronRoute({ id: "usage", run }) };
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.mocked(sentry.captureCheckIn).mockReset().mockResolvedValue("check-in-id");
  vi.mocked(sentry.captureException).mockReset();
  vi.mocked(flushLogs).mockReset();
  vi.mocked(log).mockReset();
  vi.mocked(noteCronOk).mockReset();
});

function expectNothingHappened(run: ReturnType<typeof vi.fn>) {
  expect(run).not.toHaveBeenCalled();
  expect(sentry.captureCheckIn).not.toHaveBeenCalled();
  expect(sentry.captureException).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
  expect(noteCronOk).not.toHaveBeenCalled();
  expect(flushLogs).not.toHaveBeenCalled();
}

describe("cronRoute authorization (adversarial: the gate comes before any work)", () => {
  it("answers 503 not_configured with no secret, whatever is presented, and does nothing else", async () => {
    vi.stubEnv("CRON_SECRET", "");
    for (const presented of [undefined, "Bearer ", "Bearer undefined", `Bearer ${SECRET}`]) {
      const { GET, run } = route();
      const response = await GET(request(presented));
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "not_configured" });
      expectNothingHappened(run);
    }
  });

  it("answers a bodiless 401 to a missing, wrong, near-miss or schemeless token and does nothing else", async () => {
    for (const presented of [
      undefined,
      "",
      "Bearer wrong",
      `Bearer ${SECRET}x`,
      `Bearer ${SECRET.slice(0, -1)}`,
      SECRET,
      `bearer ${SECRET}`,
    ]) {
      const { GET, run } = route();
      const response = await GET(request(presented));
      expect(response.status).toBe(401);
      expect(await response.text()).toBe("");
      expectNothingHappened(run);
    }
  });
});

describe("cronRoute pass", () => {
  it("checks in around the run, returns its summary and flushes logs", async () => {
    const { GET, run } = route();
    const response = await GET(request(`Bearer ${SECRET}`));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ swept: 2 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(sentry.captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: "diveday-usage", status: "in_progress" },
      {
        schedule: { type: "crontab", value: "6 9 * * *" },
        checkinMargin: 20,
        maxRuntime: 10,
        timezone: "Etc/UTC",
      },
    );
    expect(sentry.captureCheckIn).toHaveBeenNthCalledWith(2, {
      checkInId: "check-in-id",
      monitorSlug: "diveday-usage",
      status: "ok",
    });
    expect(log).toHaveBeenCalledWith("cron_usage.scan_complete", "info", { swept: 2 });
    expect(noteCronOk).toHaveBeenCalledExactlyOnceWith("usage", expect.any(Date));
    expect(flushLogs).toHaveBeenCalledTimes(1);
  });

  it("opens the check-in before the run starts", async () => {
    const order: string[] = [];
    vi.mocked(sentry.captureCheckIn).mockImplementation(async (checkIn) => {
      order.push(`check-in:${checkIn.status}`);
      return "check-in-id";
    });
    const { GET } = route(
      vi.fn().mockImplementation(async () => {
        order.push("run");
        return {};
      }),
    );
    await GET(request(`Bearer ${SECRET}`));
    expect(order).toEqual(["check-in:in_progress", "run", "check-in:ok"]);
  });

  it("reports a thrown pass as 503 scan_unavailable, closes the monitor as error and still flushes", async () => {
    const failure = new Error("provider unavailable for Ada Lovelace");
    const { GET } = route(vi.fn().mockRejectedValue(failure));
    const response = await GET(request(`Bearer ${SECRET}`));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "scan_unavailable" });
    // Sentry gets the real error, tagged with the pass's name.
    expect(sentry.captureException).toHaveBeenCalledWith(failure, {
      tags: { cron_scan: "usage" },
    });
    // The log line names the scan, never the error's text (it can quote a diver).
    expect(log).toHaveBeenCalledWith("cron_usage.scan_failed", "error", {
      scan: "usage",
      errorName: "Error",
      errorCode: undefined,
    });
    expect(sentry.captureCheckIn).toHaveBeenLastCalledWith({
      checkInId: "check-in-id",
      monitorSlug: "diveday-usage",
      status: "error",
    });
    expect(noteCronOk).not.toHaveBeenCalled();
    expect(flushLogs).toHaveBeenCalledTimes(1);
  });
});

describe("cronRoute id", () => {
  it("is a name config/crons.json schedules, so a route with no entry does not compile", () => {
    type Id = Parameters<typeof cronRoute>[0]["id"];
    expectTypeOf<"usage">().toExtend<Id>();
    expectTypeOf<"no-such-cron">().not.toExtend<Id>();
    expect(SCHEDULED_JOBS.map(({ name }) => name)).toContain("usage");
  });
});

describe("cronRoute monitor slug", () => {
  it("reads SENTRY_<ID>_CRON_MONITOR_SLUG, with the id upper-cased and kebab turned to snake", async () => {
    vi.stubEnv("SENTRY_USAGE_CRON_MONITOR_SLUG", "staging-usage");
    const { GET } = route();
    await GET(request(`Bearer ${SECRET}`));
    expect(sentry.captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: "staging-usage", status: "in_progress" },
      expect.anything(),
    );
  });

  it("reads the variable named by slugEnv instead when a route's predates the pattern", async () => {
    vi.stubEnv("SENTRY_RECAP_CRON_MONITOR_SLUG", "staging-recaps");
    const GET = cronRoute({
      id: "reminders",
      slugEnv: "SENTRY_RECAP_CRON_MONITOR_SLUG",
      run: async () => ({}),
    });
    await GET(request(`Bearer ${SECRET}`));
    expect(sentry.captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: "staging-recaps", status: "in_progress" },
      expect.anything(),
    );
  });

  it("passes a route's own margin and runtime to the monitor", async () => {
    const GET = cronRoute({
      id: "usage",
      checkinMargin: 60,
      maxRuntime: 30,
      run: async () => ({}),
    });
    await GET(request(`Bearer ${SECRET}`));
    expect(sentry.captureCheckIn).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({ checkinMargin: 60, maxRuntime: 30 }),
    );
  });
});

describe("cronRoute prepare", () => {
  function prepared(prepare: (request: Request) => string | Response | Promise<string | Response>) {
    const run = vi.fn(async (_request: Request, ready: string) => ({ ready }));
    const GET = cronRoute({ id: "usage", prepare, run });
    return { run, GET };
  }

  it("never prepares for a refused probe", async () => {
    const prepare = vi.fn(() => "ready");
    const { GET, run } = prepared(prepare);
    expect((await GET(request("Bearer wrong"))).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(request(`Bearer ${SECRET}`))).status).toBe(503);
    expect(prepare).not.toHaveBeenCalled();
    expectNothingHappened(run);
  });

  it("answers with a prepared Response, off the monitor, and ships its logs", async () => {
    const { GET, run } = prepared(() => Response.json({ error: "dark" }, { status: 501 }));
    const response = await GET(request(`Bearer ${SECRET}`));
    expect(response.status).toBe(501);
    expect(await response.json()).toEqual({ error: "dark" });
    expect(run).not.toHaveBeenCalled();
    expect(sentry.captureCheckIn).not.toHaveBeenCalled();
    expect(flushLogs).toHaveBeenCalledTimes(1);
  });

  it("hands run what it prepared and flushes once", async () => {
    const { GET } = prepared(async () => "ready");
    const response = await GET(request(`Bearer ${SECRET}`));
    expect(await response.json()).toEqual({ ready: "ready" });
    expect(sentry.captureCheckIn).toHaveBeenCalledTimes(2);
    expect(flushLogs).toHaveBeenCalledTimes(1);
  });

  it("lets a thrown preparation out, off the monitor, with its logs shipped", async () => {
    const { GET } = prepared(async () => {
      throw new Error("rerun failed");
    });
    await expect(GET(request(`Bearer ${SECRET}`))).rejects.toThrow("rerun failed");
    expect(sentry.captureCheckIn).not.toHaveBeenCalled();
    expect(flushLogs).toHaveBeenCalledTimes(1);
  });
});

describe("cronRoute outcome", () => {
  it.each([
    [undefined, 200],
    [500, 500],
  ] as const)(
    "answers an unhealthy pass with unhealthyStatus %s as %i, checked in as error",
    async (unhealthyStatus, status) => {
      const GET = cronRoute({
        id: "usage",

        run: async () => ({ failed: 1 }),
        healthy: (summary) => summary.failed === 0,
        unhealthyStatus,
      });
      const response = await GET(request(`Bearer ${SECRET}`));
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ failed: 1 });
      expect(sentry.captureCheckIn).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "error" }),
      );
    },
  );

  it("reports under the signals a route names, and no completion line for a null one", async () => {
    const failure = new Error("provider down");
    const run = vi.fn().mockResolvedValueOnce({}).mockRejectedValue(failure);
    const GET = cronRoute({
      id: "usage",
      signals: {
        complete: null,
        failed: "cron_usage.pass_failed",
        sentryScan: "sweeps_bootstrap",
        unavailable: "sweeps_unavailable",
      },
      run,
    });
    await GET(request(`Bearer ${SECRET}`));
    expect(log).not.toHaveBeenCalled();
    const response = await GET(request(`Bearer ${SECRET}`));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "sweeps_unavailable" });
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "cron_usage.pass_failed",
      "error",
      expect.objectContaining({ scan: "usage", errorName: "Error" }),
    );
    expect(sentry.captureException).toHaveBeenCalledWith(failure, {
      tags: { cron_scan: "sweeps_bootstrap" },
    });
  });
});
