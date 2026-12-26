// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { issueCalendarFeed, revokeCalendarFeeds } from "@/features/crew-and-boats/calendar-sync";
import { signInAtFakeGate } from "@/test/fake-session";
import { EMPTY_DB } from "@/test/sentinel-db";
import { unreachableDb } from "@/test/staff-session";
import { calendarFeedAction } from "./actions";
import "@/test/harness";

/**
 * **A scope the panel never offers mints nothing.** Whose calendar a feed is comes from the
 * session; the scope is the one thing the form controls, so anything outside the two it offers is a
 * refusal before the database is touched — `getDb` throws below, so a lost guard fails loudly.
 */

vi.mock("@/features/crew-and-boats/calendar-sync", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/crew-and-boats/calendar-sync")>();
  return {
    ...actual,
    issueCalendarFeed: vi.fn(),
    revokeCalendarFeeds: vi.fn(async () => undefined),
  };
});

function form(entries: Array<[string, string]>): FormData {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
}

describe("calendarFeedAction", () => {
  it.each([
    ["a scope it does not offer", form([["scope", "everyone"]])],
    ["no scope at all", form([["intent", "revoke"]])],
  ])("refuses %s without reaching the database", async (_label, data) => {
    vi.mocked(getDb).mockResolvedValue(unreachableDb("a refused feed must not reach the database"));
    signInAtFakeGate("captain", {
      personId: "22222222-2222-4222-8222-222222222222",
      shop: { id: "11111111-1111-4111-8111-111111111111", slug: "reef-life" },
    });

    expect(await calendarFeedAction({ status: "idle" }, data)).toEqual({ status: "denied" });
  });

  it("revokes from the panel's turn-off form, which carries no rotating flag", async () => {
    // The revoke form posts only intent and scope.
    vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
    signInAtFakeGate("captain", {
      personId: "22222222-2222-4222-8222-222222222222",
      shop: { id: "11111111-1111-4111-8111-111111111111", slug: "reef-life" },
    });

    const result = await calendarFeedAction(
      { status: "idle" },
      form([
        ["intent", "revoke"],
        ["scope", "assignments"],
      ]),
    );

    expect(result).toEqual({ status: "revoked", scope: "assignments" });
    expect(revokeCalendarFeeds).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ scope: "assignments" }),
    );
  });

  it("hands out links on DiveDay's own address, not the one the request names", async () => {
    vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
    vi.mocked(issueCalendarFeed).mockResolvedValue({ token: "feed-token", scope: "assignments" });
    signInAtFakeGate("captain", {
      personId: "22222222-2222-4222-8222-222222222222",
      shop: { id: "11111111-1111-4111-8111-111111111111", slug: "reef-life" },
    });

    expect(
      await calendarFeedAction({ status: "idle" }, form([["scope", "assignments"]])),
    ).toMatchObject({
      status: "issued",
      httpsUrl: expect.stringMatching(/^https:\/\/www\.dive\.day\/.*feed-token/),
      webcalUrl: expect.stringMatching(/^webcals?:\/\/www\.dive\.day\/.*feed-token/),
    });
  });
});
