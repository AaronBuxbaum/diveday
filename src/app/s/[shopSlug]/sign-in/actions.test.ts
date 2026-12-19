import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkRateLimit, refuseRateLimit } from "@/test/fake-rate-limit";
import { redirectedTo } from "@/test/harness";
import "@/test/fake-request-ip";

const edge = vi.hoisted(() => ({
  after: vi.fn(),
}));
vi.mock("next/server", () => ({ after: edge.after }));
const { requestDiverSignIn } = await import("./actions");

function form(email: string) {
  const data = new FormData();
  data.set("email", email);
  return data;
}

beforeEach(() => {
  edge.after.mockReset();
});

/** ADR 20261125-diver-sign-in: one answer, whoever asks; the lookup and the send are deferred. */
describe("asking for a diver sign-in link", () => {
  it.each(["known@example.com", "unknown@example.com", "not-an-email"])(
    "answers %s with the same page",
    async (email) => {
      expect(await redirectedTo(() => requestDiverSignIn("blue-mantis", form(email)))).toBe(
        "/s/blue-mantis/sign-in?sent=1",
      );
      expect(edge.after).toHaveBeenCalledTimes(email.includes("@") ? 1 : 0);
    },
  );

  it("answers a rate-limited ask the same way and sends nothing", async () => {
    refuseRateLimit();
    expect(
      await redirectedTo(() => requestDiverSignIn("blue-mantis", form("ana@example.com"))),
    ).toBe("/s/blue-mantis/sign-in?sent=1");
    expect(checkRateLimit).toHaveBeenCalledTimes(2);
    expect(edge.after).not.toHaveBeenCalled();
  });
});
