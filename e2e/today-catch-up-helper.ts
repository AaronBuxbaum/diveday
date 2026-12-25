import type { Browser, Page } from "@playwright/test";
import { DEV_STAFF_LOGINS } from "../src/db/demo/dev-credentials";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, makeActivitySafe } from "./fixtures";
import { signInAs } from "./helpers";
import { addDiverFormPath } from "./trip-page-helpers";

const staff = staffTranslator("en-US");

/** One staffer reads Today, another seats a walk-in, then the reader returns. */
export async function todayCatchUpScenario(browser: Browser, owner: Page, workerBaseURL: string) {
  const readerContext = await browser.newContext({
    baseURL: workerBaseURL,
    storageState: { cookies: [], origins: [] },
  });
  const reader = makeActivitySafe(await readerContext.newPage());
  try {
    const initialized = reader.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.request().headers()["next-action"] !== undefined &&
        new URL(response.url()).pathname === "/shop/blue-mantis",
    );
    await signInAs(reader, DEV_STAFF_LOGINS.captain);
    await initialized;
    const href = await reader
      .getByRole("link", { name: "Two-Tank Reef — Molasses & French", exact: true })
      .getAttribute("href");
    const tripId = href?.match(/\/trips\/([0-9a-f-]+)/i)?.[1];
    if (!tripId) throw new Error("Today departure link has no trip ID");
    const confirmed = owner.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === "/api/staff-activity",
    );
    await owner.goto(addDiverFormPath("blue-mantis", tripId));
    expect((await confirmed).status()).toBe(200);
    await expect(
      owner.getByRole("alertdialog", { name: staff("shared.sessionIdle.title") }),
    ).toHaveCount(0);
    // A submit sent while the page hydrates can land without posting the seating, so the
    // form is filled only once React owns it (the same wait check-in.spec.ts makes).
    await expect(owner.locator("[data-identity-menu]")).toHaveAttribute("data-hydrated", "true");
    // The identity menu streams under its own boundary, so it says nothing about the form: a press
    // before React owns the form posts natively and no seating response with a next-action header
    // ever arrives (#3828, #3759).
    await expect(owner.locator('[data-form-draft="new_diver"]')).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await owner.getByLabel("Full name").fill("Today Catchup Diver");
    await expect(owner.getByLabel("Full name")).toHaveValue("Today Catchup Diver");
    const seated = owner.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.request().headers()["next-action"] !== undefined &&
        new URL(response.url()).pathname === "/shop/blue-mantis/divers" &&
        response.headers()["x-action-redirect"]?.includes(`/trips/${tripId}`) === true,
    );
    await owner.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();
    const seatResponse = await seated;
    expect(seatResponse.status()).toBe(200);
    const redirect = seatResponse.headers()["x-action-redirect"]?.split(";")[0];
    if (!redirect) throw new Error("Walk-in action did not redirect to its trip");
    expect(new URL(redirect, seatResponse.url()).pathname).toBe(
      `/shop/blue-mantis/trips/${tripId}`,
    );
    await reader.goto("/shop/blue-mantis");
    return { reader, readerContext };
  } catch (error) {
    await readerContext.close();
    throw error;
  }
}
