import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { courses } from "@/db/schema/index";
import { mustExist } from "@/lib/platform/must-exist";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, signInAsPerson } from "@/test/harness";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { saveCourseContentAction } from "./actions";

const ctx = fileScopedShopContext();

it("saves a course's words and prices together, so trying again is not somebody else's edit", async () => {
  const { db, shop } = ctx;
  await signInAsPerson(await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL));
  const stored = async () => {
    const [course] = await db.select().from(courses).where(eq(courses.shopId, shop.id)).limit(1);
    return mustExist(course, "a seeded course");
  };
  const before = await stored();
  const form = new FormData();
  for (const [name, value] of Object.entries({
    summary: "A first breath underwater.",
    overview: "",
    durationText: "",
    groupSizeText: "",
    prerequisiteNote: "",
    includes: "",
    excludes: "",
    scheduleDaysJson: "[]",
    faqsJson: "[]",
    price: "777",
    eLearningPrice: "",
    privatePrice: "",
    expectedVersion: String(before.rowVersion),
  })) {
    form.set(name, value);
  }
  const save = () => redirectedTo(() => saveCourseContentAction(before.slug, form));

  await db.execute(
    sql`create function refuse_price() returns trigger language plpgsql as $$ begin raise exception 'lost the database'; end $$`,
  );
  await db.execute(
    sql`create trigger refuse_price before update of price_cents on courses for each row when (new.price_cents = 77700) execute function refuse_price()`,
  );
  await expect(save()).rejects.toThrow();
  expect(await stored()).toMatchObject({
    summary: before.summary,
    rowVersion: before.rowVersion,
  });

  await db.execute(sql`drop function refuse_price() cascade`);
  expect(await save()).toContain("notice=saved");
  expect(await stored()).toMatchObject({
    summary: "A first breath underwater.",
    priceCents: 77_700,
  });
});
