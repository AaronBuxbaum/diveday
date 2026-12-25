import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import type { DbExecutor } from "@/db/client";
import { bookings } from "@/db/schema";
import { DAY_MS, nowMs } from "@/lib/time/clock";
import { appDb } from "@/test/app-db";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { cancelBooking, moveBooking, restoreBooking } from "./bookings";

const ctx = fileScopedShopContext();

function whileItWaits<E extends DbExecutor>(
  executor: E,
  arrive: (tx: DbExecutor) => Promise<unknown>,
): E {
  let arrived = false;
  const watch = <T extends DbExecutor>(watched: T): T =>
    new Proxy(watched, {
      get(target, property) {
        if (property === "transaction") {
          return <R>(run: (tx: DbExecutor) => Promise<R>) =>
            target.transaction((tx) => run(watch(tx)));
        }
        if (property === "execute") {
          return async (...query: Parameters<DbExecutor["execute"]>) => {
            if (!arrived) {
              arrived = true;
              await arrive(target);
            }
            return target.execute(...query);
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return watch(executor);
}

it("does not reopen a seat that went to another boat while Undo waited for the first", async () => {
  const { db, shop } = ctx;
  const boat = (title: string) =>
    insertTrip(db, shop.id, { title, startsAt: new Date(nowMs() + 7 * DAY_MS) });
  const reef = await boat("Reef");
  const wreck = await boat("Wreck");
  const diver = await insertPerson(db, shop.id, { fullName: "Ana Moved" });
  const seat = await insertBooking(
    db,
    { shopId: shop.id, tripId: reef.id, personId: diver.id },
    { status: "cancelled" },
  );
  const meanwhile: unknown[] = [];
  const waiting = whileItWaits(db, async (tx) => {
    const other = appDb(tx);
    meanwhile.push(
      await restoreBooking(other, shop.id, seat.id),
      await moveBooking(other, {
        shopId: shop.id,
        fromTripId: reef.id,
        toTripId: wreck.id,
        bookingId: seat.id,
      }),
      await cancelBooking(other, shop.id, seat.id),
    );
  });

  const answer = await restoreBooking(waiting, shop.id, seat.id);

  expect(meanwhile).toMatchObject(["restored", { ok: true }, { ok: true }]);
  expect(answer).toBe("not_found");
  const [row] = await db
    .select({ tripId: bookings.tripId, status: bookings.status })
    .from(bookings)
    .where(eq(bookings.id, seat.id));
  expect(row).toEqual({ tripId: wreck.id, status: "cancelled" });
});
