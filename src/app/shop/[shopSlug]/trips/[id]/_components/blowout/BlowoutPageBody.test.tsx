// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@/test/fake-i18n-request";
import "@/test/harness";
import { getDb } from "@/db/client";
import type { getBlowoutPage } from "@/db/trips/blowouts";
import { staffTranslator } from "@/i18n/staff-messages";
import { signInAtFakeGate } from "@/test/fake-session";
import { EMPTY_DB } from "@/test/sentinel-db";
import { BlowoutPageBody } from "./BlowoutPageBody";

const read = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
vi.mock("@/db/trips/blowouts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/trips/blowouts")>()),
  getBlowoutPage: read,
}));
vi.mock("./ClassroomRecovery", () => ({ ClassroomRecovery: () => null }));

const t = staffTranslator("en-US");
type Page = NonNullable<Awaited<ReturnType<typeof getBlowoutPage>>>;

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
  signInAtFakeGate("owner");
});

afterEach(cleanup);

async function open(unsent: number, notice?: string) {
  const at = new Date("2099-07-20T18:00:00Z");
  read.mockResolvedValue({
    trip: { id: "trip-1", title: "Reef", startsAt: at, endsAt: at },
    blowout: {
      id: "call-1",
      calledAt: at,
      cause: "weather",
      calledByName: "Dana",
      unsent,
      divers: [],
    },
    can: { callDay: true, refund: true },
  } satisfies { trip: Partial<Page["trip"]>; blowout: Page["blowout"]; can: Page["can"] });
  render(await BlowoutPageBody({ shopSlug: "made-up-shop", tripId: "trip-1", notice }));
}

const retry = () => screen.queryByRole("button", { name: t("blowout.record.resend") });

it("offers the retry while a message is unsent", async () => {
  await open(1);
  expect(retry()).toBeVisible();
});

it("offers no retry when none is, and says why one was refused", async () => {
  await open(0, "back-on");
  expect(retry()).toBeNull();
  expect(screen.getByText(t("blowout.notices.backOn"))).toBeVisible();
});
