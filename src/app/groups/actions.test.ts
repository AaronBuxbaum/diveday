import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import type { GroupList } from "@/db/schema";
import { startGroupList } from "@/features/groups/group-list";
import { after } from "@/test/fake-next-server";
import { refuseRateLimit } from "@/test/fake-rate-limit";
import { redirectedTo } from "@/test/harness";
import "@/test/fake-request-ip";
import { SENTINEL_DB } from "@/test/sentinel-db";

vi.mock("@/features/groups/group-list", () => ({ startGroupList: vi.fn() }));

import { startGroupListAction } from "./actions";

const TYPED = {
  name: "Reef week",
  leaderName: "Ana Ruiz",
  leaderEmail: "ana@example.com",
  tripDate: "2099-06-01",
  timeZone: "America/New_York",
  place: "Key Largo",
  boatName: "",
};

function form(overrides: Partial<typeof TYPED> = {}) {
  const data = new FormData();
  for (const [name, value] of Object.entries({ ...TYPED, ...overrides })) data.set(name, value);
  return data;
}

const LIST: GroupList = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Reef week",
  leaderName: "Priya Sharma",
  leaderEmail: "priya@example.com",
  locale: "en-US",
  tripDate: "2027-03-01",
  timeZone: "America/New_York",
  place: "Key Largo",
  boatName: null,
  boatEmail: null,
  sentToBoatAt: null,
  createdAt: new Date("2026-12-01T12:00:00Z"),
  deletedAt: null,
};

const sendLeaderMail = vi.fn(async () => {});

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(SENTINEL_DB);
  vi.mocked(startGroupList).mockReset().mockResolvedValue({ list: LIST, sendLeaderMail });
});

describe("startGroupListAction", () => {
  it("starts the list, defers its mail and lands on the sent page", async () => {
    expect(await redirectedTo(() => startGroupListAction({}, form()))).toBe("/groups/sent");
    expect(after).toHaveBeenCalledWith(sendLeaderMail);
  });

  it("names refused fields and hands back what was typed", async () => {
    expect(await startGroupListAction({}, form({ leaderEmail: "nobody" }))).toEqual({
      errors: { leaderEmail: "email" },
      values: { ...TYPED, leaderEmail: "nobody" },
    });
    expect(startGroupList).not.toHaveBeenCalled();
  });

  it("starts nothing for a throttled address and keeps what was typed", async () => {
    refuseRateLimit();
    expect(await startGroupListAction({}, form())).toEqual({ rateLimited: true, values: TYPED });
    expect(startGroupList).not.toHaveBeenCalled();
  });
});
