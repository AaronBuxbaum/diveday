import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The new-diver form's action. It was an inline closure in `page.tsx` that no
 * test could import; these pin its doors: where a
 * refusal and a name match send the staffer back to, and which write each door
 * hands the form on to.
 */

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// A write the form is handed on to lands the staffer itself, so it never returns.
const handedOn = () =>
  vi.fn(async () => {
    throw new Error("HANDED_ON");
  });
vi.mock("@/app/actions/seat-diver", () => ({
  seatNewDiverAction: handedOn(),
  seatPartyAction: handedOn(),
}));
vi.mock("@/app/shop/[shopSlug]/trips/[id]/roster-seating-actions", () => ({
  addToWaitlistAction: handedOn(),
}));
vi.mock("@/db/client", () => ({ getDb: vi.fn(async () => ({ db: "handle" })) }));
vi.mock("@/features/people/divers/store", () => ({
  createDiver: vi.fn(),
  findSimilarDivers: vi.fn(),
}));
vi.mock("@/features/platform/form-drafts", () => ({ discardFormDraft: vi.fn() }));
vi.mock("@/features/platform/navigation", () => ({
  revalidateAndRedirect: vi.fn((_path: string, to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));

const { seatNewDiverAction, seatPartyAction } = await import("@/app/actions/seat-diver");
const { addToWaitlistAction } = await import(
  "@/app/shop/[shopSlug]/trips/[id]/roster-seating-actions"
);
const { createDiver, findSimilarDivers } = await import("@/features/people/divers/store");
const { discardFormDraft } = await import("@/features/platform/form-drafts");
const { revalidateAndRedirect } = await import("@/features/platform/navigation");
const { revalidatePath } = await import("next/cache");
const { requireStaffSession } = await import("@/features/accounts/session");
const { createDiverFormAction } = await import("./add-diver-actions");

const SHOP_ID = "22222222-2222-4222-8222-222222222222";
const TRIP_ID = "33333333-3333-4333-8333-333333333333";
const DIVER_ID = "44444444-4444-4444-8444-444444444444";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

/** Where the action sent the staffer, or `null` when it handed the form on. */
async function landing(fields: Record<string, string>): Promise<string | null> {
  try {
    await createDiverFormAction(form(fields));
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "HANDED_ON") return null;
    if (message.startsWith("REDIRECT:")) return message.slice("REDIRECT:".length);
    throw error;
  }
}

beforeEach(() => {
  vi.mocked(requireStaffSession).mockResolvedValue({
    user: { shopId: SHOP_ID, shopSlug: "blue-mantis", personId: "staff" },
  } as never);
  vi.mocked(findSimilarDivers).mockResolvedValue([]);
  vi.mocked(createDiver).mockResolvedValue({ id: DIVER_ID } as never);
});

afterEach(() => vi.clearAllMocks());

describe("createDiverFormAction", () => {
  it("creates the diver in the session's shop and opens their record to finish it", async () => {
    expect(await landing({ fullName: "Nadia Ruiz", email: "nadia@example.com", phone: "" })).toBe(
      `/shop/blue-mantis/divers/${DIVER_ID}?edit=1`,
    );
    expect(createDiver).toHaveBeenCalledWith(
      { db: "handle" },
      expect.objectContaining({ shopId: SHOP_ID, fullName: "Nadia Ruiz" }),
    );
    expect(revalidatePath).toHaveBeenCalledWith("/shop/blue-mantis/divers");
    expect(revalidateAndRedirect).toHaveBeenCalledWith(
      `/shop/blue-mantis/divers/${DIVER_ID}`,
      `/shop/blue-mantis/divers/${DIVER_ID}?edit=1`,
    );
    // The form was accepted, so its kept draft is finished with.
    expect(discardFormDraft).toHaveBeenCalledWith({ db: "handle" }, SHOP_ID, "staff", "new_diver");
  });

  it("sends an empty form back with its door kept, and writes nothing", async () => {
    expect(
      await landing({
        fullName: "",
        email: "",
        phone: "",
        surface: "trip-guests",
        tripId: TRIP_ID,
        waitlist: "true",
      }),
    ).toBe(
      `/shop/blue-mantis/divers?add=1&notice=invalid&surface=trip-guests&tripId=${TRIP_ID}&waitlist=true`,
    );
    expect(createDiver).not.toHaveBeenCalled();
    expect(discardFormDraft).not.toHaveBeenCalled();
  });

  it("asks before creating a second person with a name already on file", async () => {
    vi.mocked(findSimilarDivers).mockResolvedValue([{ id: DIVER_ID }] as never);
    const to = await landing({
      fullName: "Nadia Ruiz",
      email: "nadia@example.com",
      phone: "",
      surface: "departure",
      tripId: TRIP_ID,
    });
    const url = new URL(to ?? "", "https://diveday.test");
    expect(url.pathname).toBe("/shop/blue-mantis/divers");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      add: "1",
      confirmName: "Nadia Ruiz",
      confirmEmail: "nadia@example.com",
      surface: "departure",
      tripId: TRIP_ID,
    });
    expect(findSimilarDivers).toHaveBeenCalledWith({ db: "handle" }, SHOP_ID, "Nadia Ruiz");
    expect(createDiver).not.toHaveBeenCalled();
  });

  it("keeps a wait-list entry out of the party seating", async () => {
    expect(
      await landing({
        fullName: "Nadia Ruiz",
        email: "nadia@example.com",
        phone: "",
        surface: "departure",
        waitlist: "true",
        tripId: TRIP_ID,
        "member-0-minor": "true",
      }),
    ).toBeNull();
    expect(seatPartyAction).not.toHaveBeenCalled();
    expect(addToWaitlistAction).toHaveBeenCalled();
  });

  it("creates anyway once the staffer has said it is someone new", async () => {
    vi.mocked(findSimilarDivers).mockResolvedValue([{ id: "other" }] as never);
    await landing({ fullName: "Nadia Ruiz", email: "", phone: "", force: "true" });
    expect(findSimilarDivers).not.toHaveBeenCalled();
    expect(createDiver).toHaveBeenCalled();
  });

  it("hands a full trip's form to the wait list", async () => {
    const fields = {
      fullName: "Nadia Ruiz",
      email: "",
      phone: "",
      surface: "departure",
      tripId: TRIP_ID,
      waitlist: "true",
    };
    expect(await landing(fields)).toBeNull();
    expect(addToWaitlistAction).toHaveBeenCalledWith(TRIP_ID, expect.any(FormData));
    expect(createDiver).not.toHaveBeenCalled();
  });

  it("hands a seat door's form to the one seating path", async () => {
    expect(
      await landing({
        fullName: "Nadia Ruiz",
        email: "",
        phone: "",
        surface: "departure",
        tripId: TRIP_ID,
      }),
    ).toBeNull();
    expect(seatNewDiverAction).toHaveBeenCalledWith(
      "departure",
      "blue-mantis",
      expect.any(FormData),
    );
    expect(createDiver).not.toHaveBeenCalled();
    // A diver's own record seats through its own form, not this one.
    expect(
      await landing({
        fullName: "Nadia Ruiz",
        email: "",
        phone: "",
        surface: "diver",
        tripId: TRIP_ID,
      }),
    ).not.toBeNull();
  });

  it("treats a door it does not know as no door at all", async () => {
    await landing({
      fullName: "Nadia Ruiz",
      email: "",
      phone: "",
      surface: "constructor",
      tripId: TRIP_ID,
    });
    expect(seatNewDiverAction).not.toHaveBeenCalled();
    expect(createDiver).toHaveBeenCalled();
  });

  it("says so when the diver could not be created", async () => {
    vi.mocked(createDiver).mockResolvedValue(null as never);
    expect(await landing({ fullName: "Nadia Ruiz", email: "", phone: "" })).toBe(
      "/shop/blue-mantis/divers?add=1&notice=duplicate",
    );
  });
});
