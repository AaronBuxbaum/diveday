import { and, eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { formDrafts, interests } from "@/db/schema/index";
import { recordFormDraft } from "@/features/platform/form-drafts";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, signInAsPerson } from "@/test/harness";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { tookACallAction } from "./call-actions";

const ctx = fileScopedShopContext();

it("keeps a caller's half-typed details until their request is down", async () => {
  const { db, shop } = ctx;
  const personId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await signInAsPerson(personId);
  const caller = { fullName: "Cass Caller", phone: "+13055550143", interest: "Night dive" };
  await recordFormDraft(db, {
    shopId: shop.id,
    personId,
    form: "took_a_call",
    fields: Object.entries(caller),
  });
  const drafts = () =>
    db
      .select({ form: formDrafts.form })
      .from(formDrafts)
      .where(and(eq(formDrafts.shopId, shop.id), eq(formDrafts.personId, personId)));
  const asked = () =>
    db
      .select({ scope: interests.scope })
      .from(interests)
      .where(and(eq(interests.shopId, shop.id), eq(interests.name, caller.fullName)));
  const form = new FormData();
  for (const [name, value] of Object.entries({ ...caller, outcome: "date-request" })) {
    form.set(name, value);
  }
  const take = () => redirectedTo(() => tookACallAction(form));

  await db.execute(
    sql`create function refuse_ask() returns trigger language plpgsql as $$ begin raise exception 'lost the database'; end $$`,
  );
  await db.execute(
    sql`create trigger refuse_ask before insert on interests for each row execute function refuse_ask()`,
  );
  await expect(take()).rejects.toThrow();
  expect(await drafts()).toEqual([{ form: "took_a_call" }]);

  await db.execute(sql`drop function refuse_ask() cascade`);
  expect(await take()).toContain("call-logged");
  expect(await asked()).toHaveLength(1);
  expect(await drafts()).toEqual([]);
});
