// @vitest-environment jsdom
import { and, eq, isNotNull } from "drizzle-orm";
import { prerender } from "react-dom/static";
import { describe, expect, it } from "vitest";
import "@/test/client-navigation";
import { people, personRoles, waiverRecords } from "@/db/schema";
import { deleteDiver } from "@/features/people/divers";
import { staffTranslator } from "@/i18n/staff-messages";
import { fileScopedShopContext } from "@/test/db";
import { signInAs } from "@/test/harness";
import { insertPerson } from "@/test/rows";
import ComputerDivesPage from "../computer-dives/page";
import MergePage from "../merge/[survivorId]/page";
import DiverDetailPage from "../page";
import SignedWaiverPage from "../waivers/[recordId]/page";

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

/** The filled controls on a screen, closed groups included, by the words on them. */
async function filledControls(page: React.ReactNode) {
  const { prelude } = await prerender(page);
  const screen = document.createElement("div");
  screen.innerHTML = await new Response(prelude).text();
  return [...screen.querySelectorAll("a, button, summary")]
    .filter((control) => control.classList.contains("bg-primary"))
    .map((control) => control.textContent);
}

const searchParams = Promise.resolve({});

async function primariesOn(personId: string) {
  const params = Promise.resolve({ shopSlug: ctx.shop.slug, personId });
  return filledControls(await DiverDetailPage({ params, searchParams }));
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

  it("is on none of the pages under the record", async () => {
    await signInAs("owner");
    const shopSlug = ctx.shop.slug;
    const { id: personId } = await insertPerson(ctx.db, ctx.shop.id);
    const { id: survivorId } = await insertPerson(ctx.db, ctx.shop.id);
    const [signed] = await ctx.db
      .select({ recordId: waiverRecords.id, personId: waiverRecords.personId })
      .from(waiverRecords)
      .where(and(eq(waiverRecords.shopId, ctx.shop.id), isNotNull(waiverRecords.signedAt)))
      .limit(1);
    if (!signed) throw new Error("the seeded shop has no signed waiver");
    const pages = [
      await ComputerDivesPage({ params: Promise.resolve({ shopSlug, personId }), searchParams }),
      await MergePage({
        params: Promise.resolve({ shopSlug, personId, survivorId }),
        searchParams,
      }),
      await SignedWaiverPage({ params: Promise.resolve({ shopSlug, ...signed }), searchParams }),
    ];
    for (const page of pages) expect(await filledControls(page)).toEqual([]);
  });
});
