// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import "@/test/fake-next-server";
import "@/test/fake-rate-limit";
import "@/test/fake-request-ip";
import "@/test/harness";
import { getDb } from "@/db/client";
import {
  addDiversAsLeader,
  deleteListAsLeader,
  readLeaderPage,
  startGroupList,
} from "@/features/groups/group-list";
import { mintGroupLink } from "@/features/groups/group-list/links";
import { toEmail } from "@/lib/people/email";
import { fileScopedShopContext } from "@/test/db";
import { instance } from "@/test/narrow";
import { removeDiverAction } from "./actions";

const ctx = fileScopedShopContext();

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(ctx.db);
});

async function listWithOneDiver() {
  const { db } = ctx;
  const { list } = await startGroupList(db, {
    name: "Reef Rats",
    leaderName: "Maya Chen",
    leaderEmail: toEmail("maya@example.com"),
    locale: "en-US",
    tripDate: "2099-03-06",
    timeZone: "America/New_York",
    place: "Key Largo",
    boatName: null,
  });
  const token = await mintGroupLink(db, { purpose: "group_leader", list, subjectId: list.id });
  await addDiversAsLeader(db, token, "Ana Ruiz, ana@example.com");
  const page = await readLeaderPage(db, token);
  return { token, diverId: page?.divers[0]?.id ?? "" };
}

async function removeLandsOn(token: string, diverId: string) {
  const form = new FormData();
  form.set("diverId", diverId);
  try {
    await removeDiverAction(token, form);
  } catch (error) {
    return instance(error, Error).message.replace("REDIRECT:", "");
  }
  throw new Error("returned without redirecting");
}

it("says removed once the diver is off the list", async () => {
  const { token, diverId } = await listWithOneDiver();
  expect(await removeLandsOn(token, diverId)).toBe(`/group/${token}?done=removed`);
  expect((await readLeaderPage(ctx.db, token))?.divers).toHaveLength(0);
});

it("never says removed when no diver was named", async () => {
  const { token } = await listWithOneDiver();
  expect(await removeLandsOn(token, "not-a-diver")).toBe(`/group/${token}`);
  expect((await readLeaderPage(ctx.db, token))?.divers).toHaveLength(1);
});

it("never says removed on a list that is gone", async () => {
  const { token, diverId } = await listWithOneDiver();
  await deleteListAsLeader(ctx.db, token);
  expect(await removeLandsOn(token, diverId)).toBe(`/group/${token}`);
});
