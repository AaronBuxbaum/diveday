// @vitest-environment jsdom
import { and, eq } from "drizzle-orm";
import { prerender } from "react-dom/static";
import { describe, expect, it } from "vitest";
import "@/test/client-navigation";
import { people, personRoles } from "@/db/schema";
import { deleteDiver } from "@/features/people/divers";
import { staffTranslator } from "@/i18n/staff-messages";
import { fileScopedShopContext } from "@/test/db";
import { signInAs } from "@/test/harness";
import DiverDetailPage from "../page";

/**
 * **The record has exactly one primary-weight control.** The second of the two rules ADR
 * 20260827-people-not-lists pins on the diver record ("Book them on a departure is the page's **one
 * primary**").
 */

const ctx = fileScopedShopContext();
const t = staffTranslator("en-US");
const BOOK = t("divers.bookActivity.bookDeparture");
const RESTORE = t("divers.removed.restore");

async function everyDiverId() {
  const rows = await ctx.db
    .select({ id: people.id })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(and(eq(people.shopId, ctx.shop.id), eq(personRoles.role, "diver")));
  expect(rows.length).toBeGreaterThan(0);
  return rows.map((row) => row.id);
}

/** The filled controls on a diver's record, closed groups included, by the words on them. */
async function primariesOn(personId: string) {
  const { prelude } = await prerender(
    await DiverDetailPage({
      params: Promise.resolve({ shopSlug: ctx.shop.slug, personId }),
      searchParams: Promise.resolve({}),
    }),
  );
  const screen = document.createElement("div");
  screen.innerHTML = await new Response(prelude).text();
  return [...screen.querySelectorAll("a, button, summary")]
    .filter((control) => control.classList.contains("bg-primary"))
    .map((control) => control.textContent);
}

describe("the diver record's one primary", () => {
  it("is Book, on every live record", async () => {
    await signInAs("owner");
    for (const personId of (await everyDiverId()).slice(0, 8)) {
      expect(await primariesOn(personId)).toEqual([BOOK]);
    }
  });

  it("is Restore on a removed one, and Book is gone", async () => {
    await signInAs("owner");
    const [personId = ""] = await everyDiverId();
    expect(await deleteDiver(ctx.db, ctx.shop.id, personId)).toBeTruthy();
    expect(await primariesOn(personId)).toEqual([RESTORE]);
  });
});
