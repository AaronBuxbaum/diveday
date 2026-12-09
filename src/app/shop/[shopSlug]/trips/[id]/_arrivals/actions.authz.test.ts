// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { staffSession } from "@/test/staff-session";

/**
 * **Every door on the counter takes a session first, and something notices if
 * one stops**.
 *
 * Every exported action is a declaration on the staff pipeline
 * (`defineAction`/`defineAnswer`, `src/features/platform/server-action.ts`),
 * which reads the session before anything else, and the write is scoped by
 * the session's shop. Two nets:
 *
 * 1. **The roster**, read off the source: every export is a declaration, filed
 *    by the gate it names. Read from the file rather than the module's exports,
 *    so a hand-written action cannot slip in beside them.
 * 2. **The behaviour**: with the session refused, every action has to refuse
 *    too, and none of them may reach the database.
 *
 * There is no role list to check here. The counter's actions are the day's work
 * — arrivals, a seat given back, an identity attested — and `src/lib/accounts/authz.ts` is explicit that those stay open to every
 * live staff role; `requireStaffSession` re-reads the account on every call, so
 * "live" is a fact and not a 30-day-old claim.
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

  /** Every export, filed by the gate its declaration names, or `HAND_WRITTEN`. */
  function exportedGates(): Map<string, string> {
    const source = readFileSync(
      new URL("./actions.ts", import.meta.url).pathname.replace(/%5B/g, "[").replace(/%5D/g, "]"),
      "utf8",
    );
    const gates = new Map<string, string>();
    for (const match of source.matchAll(/^export (?:async function|const) (\w+)/gm)) {
      const name = match[1];
      if (!name || match.index === undefined) continue;
      const head = source.slice(match.index, source.indexOf("\n  run:", match.index));
      gates.set(
        name,
        /= define(?:Action|Answer)\(\{\n {2}gate: "staff",/.test(head) ? "STAFF" : "HAND_WRITTEN",
      );
    }
    return gates;
  }

  it("files every exported action under the gate its declaration names", () => {
    expect(Object.fromEntries(exportedGates())).toEqual(
      Object.fromEntries(STAFF.map((name) => [name, "STAFF"])),
    );
  });
});

/**
 * The same six, refused. `requireStaffSession` throws for a caller who is not
 * live staff — a redirect to sign-in (`src/features/accounts/session.ts`) — and an
 * action that swallowed that, or never called it, would read the database anyway.
 */
describe("a refused session at the counter", () => {
  /**
   * One invoker per exported action, because their signatures may differ. Checked for exhaustiveness against the source
   * in the roster above, so a new action cannot arrive without one.
   */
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
   * The negative control for the case above: with a session granted, the very
   * next thing each of them does is open the database. Without this, an action
   * that had lost its gate *and* its write would pass the refusal case for the
   * wrong reason.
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
