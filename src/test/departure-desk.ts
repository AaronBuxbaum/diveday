import { count, eq, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { staffShifts, tripAssignments, trips } from "@/db/schema/index";
import { nowMs } from "@/lib/time/clock";
import { EVERY_WEEKDAY } from "@/lib/trips/recurrence";
import { holdRowLock, type PostgresTestDatabase, waitForLockWaiters } from "@/test/postgres";
import { insertPerson, insertShop, insertUserAccount } from "@/test/rows";

export const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A shop with an owner at the desk, a divemaster on shift, and a morning three days out. */
export async function desk(db: AppDb) {
  const { id: shopId } = await insertShop(db, { name: "Reef", slug: "reef", timezone: "UTC" });
  const boss = await insertPerson(db, shopId, { fullName: "Boss", roles: ["owner"] });
  await insertUserAccount(db, boss.id, { email: "boss@example.com", status: "active" });
  const mate = await insertPerson(db, shopId, { fullName: "Dee", roles: ["divemaster"] });
  const startsAt = new Date(Math.ceil(nowMs() / DAY_MS) * DAY_MS + 3 * DAY_MS + 9 * HOUR_MS);
  await db.insert(staffShifts).values({
    shopId,
    personId: mate.id,
    startsAt: new Date(startsAt.getTime() - DAY_MS),
    endsAt: new Date(startsAt.getTime() + 10 * DAY_MS),
  });
  const endsAt = new Date(startsAt.getTime() + 4 * HOUR_MS);
  const author = { shopId, actorPersonId: boss.id };
  return { author, crew: [mate.id], shape: { shopId, startsAt, endsAt, capacity: 8 } };
}

/**
 * Starts a crewed daily run and stops it while its first date's crew is being written, for a test
 * to queue something behind it. `add` is the product's own `addRun`.
 */
export async function runStoppedAtItsFirstCrew<Added>(
  pg: PostgresTestDatabase,
  add: (
    db: AppDb,
    author: Awaited<ReturnType<typeof desk>>["author"],
    plan: ReturnType<typeof dailyRun>,
  ) => Promise<Added>,
  { author, crew, shape }: Awaited<ReturnType<typeof desk>>,
) {
  await pg.db.execute(
    sql`create function hold_crew() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(281035); return new; end $$`,
  );
  await pg.db.execute(
    sql`create trigger hold_crew before insert on trip_assignments for each row execute function hold_crew()`,
  );
  const gate = await holdRowLock(pg, sql`select pg_advisory_xact_lock(281035)`);
  const adding = add(pg.connect(), author, dailyRun(shape, crew));
  void adding.catch(() => undefined);
  await waitForLockWaiters(pg.db, 1);
  const datesCrewed = async () => {
    const [row] = await pg.db
      .select({ dates: count() })
      .from(tripAssignments)
      .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
      .where(eq(trips.title, "Daily"));
    return row?.dates ?? 0;
  };
  return { adding, gate, datesCrewed };
}

function dailyRun(shape: Awaited<ReturnType<typeof desk>>["shape"], crew: string[]) {
  return {
    run: {
      ...shape,
      title: "Daily",
      frequency: "weekly" as const,
      intervalWeeks: 1,
      weekdays: EVERY_WEEKDAY,
      anchorDate: shape.startsAt.toISOString().slice(0, 10),
      endsOn: null,
      timeZone: "UTC",
      template: { startsAt: shape.startsAt, endsAt: shape.endsAt },
    },
    crew,
    asked: { interestIds: [] },
  };
}
