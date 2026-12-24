import { afterEach, expect, it, vi } from "vitest";
import type { Notification } from "@/lib/messages/notifications";
import { toEmail } from "@/lib/people/email";
import { DAY_MS, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { readBoatList, sendListToBoat, startGroupList } from ".";
import { mintGroupLink } from "./links";

const ctx = fileScopedShopContext();

const mailed = vi.hoisted((): { to: string; url: string }[] => []);
vi.mock("@/lib/messages/notifications", async (original) => ({
  ...(await original<typeof import("@/lib/messages/notifications")>()),
  notify: async (mail: Notification) => {
    if (mail.kind === "group_list" && "url" in mail) mailed.push({ to: mail.to, url: mail.url });
    return { status: "sent" };
  },
}));

afterEach(() => vi.unstubAllEnvs());

it("opens the boat's emailed list on the trip day of a trip made 450 days ahead", async () => {
  const { db } = ctx;
  const start = nowMs();
  const onDay = (days: number) =>
    vi.stubEnv("DIVEDAY_CLOCK", new Date(start + days * DAY_MS).toISOString());
  const { list } = await startGroupList(db, {
    name: "Reef Rats",
    leaderName: "Maya Chen",
    leaderEmail: toEmail("maya@example.com"),
    locale: "en-US",
    tripDate: new Date(start + 450 * DAY_MS).toISOString().slice(0, 10),
    timeZone: "America/New_York",
    place: "Key Largo",
    boatName: null,
  });
  const leader = await mintGroupLink(db, { purpose: "group_leader", list, subjectId: list.id });

  onDay(390);
  const sent = await sendListToBoat(db, leader, toEmail("trips@example.com"));
  if (!sent) throw new Error("the leader's link should still open");
  await sent.send();
  const boat = new URL(mailed.at(-1)?.url ?? "https://none.example/x").pathname.split("/").at(-1);

  onDay(450);
  expect(await readBoatList(db, boat ?? "")).not.toBeNull();
});
