import { type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

async function constraintBroken(query: SQL): Promise<string | undefined> {
  return ctx.db.transaction(async (tx) =>
    tx.execute(query).then(
      () => undefined,
      (error: { cause?: { constraint?: string } }) => error.cause?.constraint,
    ),
  );
}

describe.each(["Ana@Example.com", " ana@example.com", "ana@example.com "])(
  "an address stored as %j",
  (address) => {
    it("is refused on people, by insert and by update", async () => {
      expect(
        await constraintBroken(
          sql`insert into people (shop_id, full_name, email) values (${ctx.shop.id}, 'Ana', ${address})`,
        ),
      ).toBe("people_email_canonical");
      expect(
        await constraintBroken(
          sql`update people set email = ${address} where id = (select id from people where shop_id = ${ctx.shop.id} limit 1)`,
        ),
      ).toBe("people_email_canonical");
    });

    it("is refused on user_accounts, by insert and by update", async () => {
      const personWithoutLogin = sql`(select p.id from people p where p.shop_id = ${ctx.shop.id} and not exists (select 1 from user_accounts a where a.person_id = p.id) limit 1)`;
      expect(
        await constraintBroken(
          sql`insert into user_accounts (person_id, email) values (${personWithoutLogin}, ${address})`,
        ),
      ).toBe("user_accounts_email_canonical");
      expect(
        await constraintBroken(
          sql`update user_accounts set email = ${address} where id = (select id from user_accounts limit 1)`,
        ),
      ).toBe("user_accounts_email_canonical");
    });
  },
);

describe("an address already in the stored form", () => {
  it("is kept, and so is a diver with none", async () => {
    expect(
      await constraintBroken(
        sql`insert into people (shop_id, full_name, email) values (${ctx.shop.id}, 'Ana', 'ana-canonical@example.com'), (${ctx.shop.id}, 'Ben', null)`,
      ),
    ).toBeUndefined();
  });

  it("is held by one live diver of a shop at a time", async () => {
    expect(
      await constraintBroken(
        sql`insert into people (shop_id, full_name, email) values (${ctx.shop.id}, 'Ana', 'ana-twice@example.com'), (${ctx.shop.id}, 'Ana', 'ana-twice@example.com')`,
      ),
    ).toBe("people_shop_email_unique");
  });
});
