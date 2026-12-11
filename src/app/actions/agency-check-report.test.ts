import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));
vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn(async () => ({}) as never) };
});

const { requireStaffSession } = await import("@/features/accounts/session");
const { log } = await import("@/lib/platform/log");
const { reportAgencyCheckPageAction, sendCertCheckTryReportAction } = await import(
  "./agency-check-report"
);
const { RATE_LIMITS } = await import("@/lib/platform/rate-limit");

/**
 * A failed check's report: one log line, from a signed-in staffer, and never
 * more of them than a person checking cards could send (security review R7 1).
 */
function post(): FormData {
  const formData = new FormData();
  formData.set("agency", "ssi");
  formData.set("reason", "timeout");
  formData.set("version", "1.5.0");
  return formData;
}

function signIn(personId: string, shopId: string) {
  vi.mocked(requireStaffSession).mockResolvedValue({
    user: { shopId, personId, roles: ["owner"] },
  } as never);
}

afterEach(() => {
  vi.mocked(log).mockClear();
});

describe("reportAgencyCheckPageAction", () => {
  it("logs one line per report, and stops logging a staffer past their hour's allowance", async () => {
    signIn("person-report-a", "shop-report-a");
    const allowance = RATE_LIMITS.agencyCheckReportByPerson.capacity;
    for (let sent = 0; sent < allowance + 1; sent += 1) {
      await reportAgencyCheckPageAction(post());
    }
    expect(log).toHaveBeenCalledTimes(allowance);
    expect(log).toHaveBeenLastCalledWith(
      "agency_check.page_shape",
      "warn",
      expect.objectContaining({ shopId: "shop-report-a", agency: "ssi", reason: "timeout" }),
    );

    // Another staffer at another shop still reports.
    signIn("person-report-b", "shop-report-b");
    await reportAgencyCheckPageAction(post());
    expect(log).toHaveBeenCalledTimes(allowance + 1);
  });

  it("stops logging a shop past its hour's allowance, whichever staffer sends", async () => {
    const allowance = RATE_LIMITS.agencyCheckReportByShop.capacity;
    for (let sent = 0; sent < allowance + 1; sent += 1) {
      signIn(`person-shop-c-${sent}`, "shop-report-c");
      await reportAgencyCheckPageAction(post());
    }
    expect(log).toHaveBeenCalledTimes(allowance);
  });
});

describe("sendCertCheckTryReportAction", () => {
  const report = {
    report: "diveday-cert-check-try",
    at: "2026-12-04T10:00:00.000Z",
    extension: "1.8.0",
    minimum: "1.8.0",
    agencies: ["ssi", "naui"],
    elearning: ["padi"],
    samples: {
      ssi: { result: "passed", hostAccess: true, missing: [] },
      naui: { result: "failed", hostAccess: false, missing: ["birthDate"] },
    },
    padi: "signed_out",
    browser: "Chrome",
  };

  it("logs what the steps came to, with the shop off the session", async () => {
    signIn("person-try-a", "shop-try-a");
    expect(await sendCertCheckTryReportAction(JSON.stringify(report))).toEqual({ ok: true });
    expect(log).toHaveBeenCalledWith(
      "cert_check.try_report",
      "info",
      expect.objectContaining({
        shopId: "shop-try-a",
        extension: "1.8.0",
        padi: "signed_out",
        samples: "ssi:passed naui:failed:blocked:missing=birthDate",
      }),
    );
  });

  it("refuses a report that is not one, and logs nothing", async () => {
    signIn("person-try-b", "shop-try-b");
    expect(await sendCertCheckTryReportAction("not json")).toEqual({ ok: false });
    expect(
      await sendCertCheckTryReportAction(
        JSON.stringify({ ...report, samples: { naui: { result: "<b>", missing: [] } } }),
      ),
    ).toEqual({ ok: false });
    expect(log).not.toHaveBeenCalled();
  });
});
