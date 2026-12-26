import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { recordRollCall } from "@/db/boarding/manifests";
import { startBookingCheckout } from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { bookings, tripRequirements } from "@/db/schema";
import { getReadyPageData } from "@/features/boarding/ready";
import { diverTranslator } from "@/i18n/messages";
import { nowDate } from "@/lib/time/clock";
import { markArrived } from "@/test/arrivals";
import { fileScopedShopContext } from "@/test/db";
import { drawnInPlace } from "@/test/element-of";
import { recordingCheckout } from "@/test/fakes";
import { insertStaff } from "@/test/rows";
import { everyElement } from "@/test/server-tree";
import { ThreadSections } from "./ThreadSections";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
const MIN = 60_000;

async function scene(minutesLeft: number) {
  const { db, shop, reef, bookingIds } = await checkoutContext();
  const id = bookingIds[0];
  await db
    .update(tripRequirements)
    .set({ minimumCertificationLevel: null, requiresWaiver: false, requiresPayment: false })
    .where(eq(tripRequirements.tripId, reef.id));
  await db
    .update(bookings)
    .set({ groupHoldUntil: new Date(nowDate().getTime() + minutesLeft * MIN) })
    .where(eq(bookings.id, id));
  const door = async () => {
    const data = await getReadyPageData(db, { shopId: shop.id, bookingId: id });
    if (data?.kind !== "live") throw new Error("not live");
    const tree = drawnInPlace(
      ThreadSections({
        context: {
          token: "tok",
          data,
          locale: "en-US",
          t: diverTranslator("en-US"),
          fullShop: null,
          fullTrip: null,
          tripDives: [],
          changeEvents: [],
          publicCrew: [],
          partySeatClaims: [],
          partyAllSet: false,
          flySafePlan: null,
        },
      }),
      new Set(["GroupHoldPayment"]),
    );
    return {
      canPay: data.canPay,
      payButton: everyElement(tree).some((node) => node.props.children === "Pay for this trip"),
      payBy: everyElement(tree).some((node) => /^Pay by /.test(String(node.props.children))),
    };
  };
  const pay = async () => {
    const out = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, [id]),
      recordingCheckout().provider,
    );
    return out.ok ? "ok" : out.reason;
  };
  return { db, shop, reef, id, door, pay };
}

describe("the diver's own Pay button on a boat that does not require payment to board", () => {
  it("is there while the hold runs", async () => {
    expect(await (await scene(120)).door()).toEqual({ canPay: true, payButton: true, payBy: true });
  });
  it("stays after the desk checks the diver in, two hours before the deadline", async () => {
    const s = await scene(120);
    await markArrived(s.db, s.id);
    expect(await s.door()).toEqual({ canPay: true, payButton: true, payBy: false });
  });
  it("is there for a checked-in diver after the deadline", async () => {
    const s = await scene(-5);
    await markArrived(s.db, s.id);
    expect(await s.door()).toEqual({ canPay: true, payButton: true, payBy: false });
  });
});

describe("the checkout behind it", () => {
  it("takes a crew-marked diver's payment after the deadline", async () => {
    const s = await scene(-5);
    const staff = await insertStaff(s.db, s.shop.id, ["divemaster"]);
    expect(
      await recordRollCall(s.db, {
        shopId: s.shop.id,
        tripId: s.reef.id,
        bookingId: s.id,
        recordedByPersonId: staff.id,
        status: "boarded",
      }),
    ).toMatchObject({ ok: true });
    expect(await s.pay()).toBe("ok");
  });
  it("refuses a diver nobody has seen", async () => {
    expect(await (await scene(-5)).pay()).toBe("invalid");
  });
  it("refuses again once the check-in is undone", async () => {
    const s = await scene(-5);
    await markArrived(s.db, s.id);
    await markArrived(s.db, s.id, {
      status: "cleared",
      occurredAt: new Date(nowDate().getTime() + 1000),
    });
    expect(await s.pay()).toBe("invalid");
  });
});
