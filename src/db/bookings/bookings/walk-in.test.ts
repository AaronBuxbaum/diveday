import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { peopleWithRemoved } from "@/db/schema";
import { toEmailOrNull } from "@/lib/people/email";
import { fileScopedShopContext } from "@/test/db";
import { insertPerson } from "@/test/rows";
import { writeWalkIn } from "./walk-in";

const ctx = fileScopedShopContext();

describe("writeWalkIn when another booking wrote the address first", () => {
  async function walkInAs(fullName: string) {
    const { db, shop } = ctx;
    const email = toEmailOrNull("shared-inbox@example.com");
    const holder = await insertPerson(db, shop.id, { fullName: "Ana Reyes", email });
    const written = await writeWalkIn(
      db,
      {
        actor: "public",
        shopId: shop.id,
        tripId: "00000000-0000-4000-8000-000000000000",
        fullName,
        freshPerson: { dateOfBirth: "1990-04-02" },
      },
      { fullName, email },
    );
    return { db, holder, written, email };
  }

  it("gives a different name on that address a record of its own, mailed at the shared inbox", async () => {
    const { db, holder, written, email } = await walkInAs("Bruno Reyes");
    expect(written).toMatchObject({ addressless: true, deliveryEmail: email });
    expect(written.person).toMatchObject({
      fullName: "Bruno Reyes",
      email: null,
      dateOfBirth: "1990-04-02",
    });
    const [kept] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, holder.id));
    expect(kept).toMatchObject({ fullName: "Ana Reyes", email });
  });

  it("seats the same name on the record that landed", async () => {
    const { holder, written } = await walkInAs("Ana Reyes");
    expect(written).toMatchObject({ addressless: false, deliveryEmail: null });
    expect(written.person.id).toBe(holder.id);
  });
});
