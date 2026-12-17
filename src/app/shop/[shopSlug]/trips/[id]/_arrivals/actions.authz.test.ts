// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { redirectedTo, staffSession, unreachableDb } from "@/test/staff-session";

/**
 * **Every door on the counter takes a session first, and something notices if one stops**. Every
 * exported action is a declaration on the staff pipeline (`defineAction`/`defineAnswer`,
 * `src/features/platform/server-action.ts`), which reads the session before anything else, and the
 * write is scoped by the session's shop.
 */

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));

const { getDb } = await import("@/db/client");
const { requireStaffSession } = await import("@/features/accounts/session");
const {
  checkInAction,
  markNoShowAction,
  offerAnotherDayAction,
  turnAwayAction,
  undoCheckInAction,
  undoNoShowAction,
} = await import("./actions");

const SHOP_SLUG = "reef-life";
const FOCUS_TRIP_ID = "33333333-3333-4333-8333-333333333333";
/** A *well-formed* id on purpose: a malformed one is refused before the
 * database is reached, which would hide a missing gate rather than expose it. */
const BOOKING_ID = "55555555-5555-4555-8555-555555555555";

describe("who may run each action at the counter", () => {
  /** The only gate on this surface: a live staff session, re-read on every call. */
  const STAFF = [
    "checkInAction",
    "undoCheckInAction",
    "markNoShowAction",
    "undoNoShowAction",
    "turnAwayAction",
    "offerAnotherDayAction",
  ];

  it("files every exported action under the gate its declaration names", async () => {
    const actions = await import("./actions");
    expect(Object.keys(actions).sort()).toEqual([...STAFF].sort());
    vi.mocked(getDb).mockResolvedValue(unreachableDb("the staff gate asks the database nothing"));
    vi.mocked(requireStaffSession).mockResolvedValue(
      staffSession({ shopId: "shop-1", shopSlug: SHOP_SLUG, personId: "person-1" }),
    );
    for (const [name, action] of Object.entries(actions)) {
      const to = await redirectedTo(() =>
        (action as (tripId: string, form: FormData) => Promise<unknown>)(
          FOCUS_TRIP_ID,
          new FormData(),
        ),
      );
      expect([name, to]).toEqual([
        name,
        `/shop/${SHOP_SLUG}/trips/${FOCUS_TRIP_ID}?notice=invalid`,
      ]);
    }
  });
});

/** The same six, refused. */
describe("a refused session at the counter", () => {
  /** One invoker per exported action, because their signatures may differ. */
  const INVOKE: Record<string, (form: FormData) => Promise<unknown>> = {
    checkInAction: (form) => checkInAction(FOCUS_TRIP_ID, form),
    undoCheckInAction: (form) => undoCheckInAction(FOCUS_TRIP_ID, form),
    markNoShowAction: (form) => markNoShowAction(FOCUS_TRIP_ID, form),
    undoNoShowAction: (form) => undoNoShowAction(FOCUS_TRIP_ID, form),
    turnAwayAction: (form) => {
      form.set("reason", "card");
      return turnAwayAction(FOCUS_TRIP_ID, form);
    },
    offerAnotherDayAction: (form) => {
      form.set("offerTripId", FOCUS_TRIP_ID);
      form.set("personId", BOOKING_ID);
      return offerAnotherDayAction(FOCUS_TRIP_ID, form);
    },
  };

  function bookingForm(): FormData {
    const form = new FormData();
    form.set("bookingId", BOOKING_ID);
    return form;
  }

  it.each(Object.keys(INVOKE))("%s refuses without reading anything", async (name) => {
    vi.mocked(getDb).mockImplementation(() => {
      throw new Error("a gated action must not reach the database");
    });
    vi.mocked(requireStaffSession).mockRejectedValue(new Error("REDIRECT:/sign-in"));
    const invoke = INVOKE[name];
    if (!invoke) throw new Error(`no invoker for ${name}`);

    await expect(invoke(bookingForm())).rejects.toThrow("REDIRECT:/sign-in");
    expect(getDb).not.toHaveBeenCalled();
  });

  /**
   * The negative control for the case above: with a session granted, the very next thing each of
   * them does is open the database.
   */
  it.each(Object.keys(INVOKE))("%s does reach the database once signed in", async (name) => {
    vi.mocked(getDb).mockImplementation(() => {
      throw new Error("reached the database");
    });
    vi.mocked(requireStaffSession).mockResolvedValue(
      staffSession({
        shopId: "11111111-1111-4111-8111-111111111111",
        shopSlug: SHOP_SLUG,
        personId: "22222222-2222-4222-8222-222222222222",
      }),
    );
    const invoke = INVOKE[name];
    if (!invoke) throw new Error(`no invoker for ${name}`);

    await expect(invoke(bookingForm())).rejects.toThrow("reached the database");
  });
});
