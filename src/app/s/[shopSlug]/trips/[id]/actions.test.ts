import { and, eq, inArray } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { verifyBookingCapability } from "@/db/bookings/booking-capabilities";
import type { AppDb } from "@/db/client";
import { bookingCapabilities, bookings, cards, peopleWithRemoved, shops } from "@/db/schema";
import { createTrip } from "@/db/trips/trips-create";
import { issueBookingHandoff, readKnownDiver } from "@/features/bookings/booking-handoff/store";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";

const capabilityIssueHook = vi.hoisted(() => ({
  beforeIssue: null as ((input: { bookingId: string; purpose: string }) => Promise<void>) | null,
}));

/**
 * **The public booking form asks nothing about anybody's diving, and this
 * action reads nothing about it either.**
 *
 * It asked, per diver, between 2026-08-20 and 2026-08-27 (ADR
 * 20260820-attested-at-booking-verified-at-boarding and its 2026-08-27
 * amendment); `/ready/<token>` asks the diver whose booking it is instead.
 * The parse went with the fields rather than being left standing, for the
 * reason the nitrox tick was taken out of this action: an action that accepts
 * what no form renders is a route a hand-crafted POST has and an honest diver
 * does not — here, one that writes a self-declared certification onto a
 * **named person's** record from an anonymous page.
 *
 * The real action on a real database. Only the framework edge (`next/*`), the
 * request's IP and locale are stubbed; `createBookingParty` is the real one,
 * wrapped in a spy so a test can also read what the action asked of it, and
 * the rate limiter is spied the same way so a test can count tokens. The
 * bucket mechanics themselves are `src/lib/platform/rate-limit.test.ts`'s.
 */

const ctx = fileScopedShopContext();

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`REDIRECT:${path}`);
  }),
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
// `bookSpot` reads the partner-referral cookie; an empty jar is
// the ordinary booking nobody referred.
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/db/bookings/bookings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/bookings/bookings")>();
  return { ...actual, createBookingParty: vi.fn(actual.createBookingParty) };
});
vi.mock("@/db/bookings/booking-capabilities", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/bookings/booking-capabilities")>();
  return {
    ...actual,
    issueBookingCapability: vi.fn(async (db, input) => {
      await capabilityIssueHook.beforeIssue?.(input);
      return actual.issueBookingCapability(db, input);
    }),
  };
});
vi.mock("@/lib/platform/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("@/features/platform/sentry-server", () => ({ sentry: { captureException: vi.fn() } }));
vi.mock("@/features/bookings/booking-handoff", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/bookings/booking-handoff")>();
  return { ...actual, consumeBookingHandoff: vi.fn(actual.consumeBookingHandoff) };
});
vi.mock("./send-join-mail", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./send-join-mail")>();
  return { ...actual, sendJoinMail: vi.fn(actual.sendJoinMail) };
});
vi.mock("./_lib/record-lead-booker-locale", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./_lib/record-lead-booker-locale")>();
  return { ...actual, recordLeadBookerLocale: vi.fn(actual.recordLeadBookerLocale) };
});
vi.mock("./_lib/issue-returning-diver-receipt", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./_lib/issue-returning-diver-receipt")>();
  return {
    ...actual,
    issueReturningDiverReceiptForBooking: vi.fn(actual.issueReturningDiverReceiptForBooking),
  };
});
// The locale is read off the request's cookies, which do not exist here. The
// words themselves stay real, so an error message that stopped resolving would
// still show up as an empty `state.error`.
vi.mock("@/i18n/request", () => ({
  requestLocale: vi.fn(async () => "en-US" as const),
  requestFirstHandLocale: vi.fn(async () => "en-US" as const),
}));
vi.mock("@/lib/platform/request-ip", () => ({ clientIp: vi.fn(async () => "203.0.113.7") }));
vi.mock("@/lib/platform/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform/rate-limit")>();
  return { ...actual, checkRateLimit: vi.fn(async () => ({ allowed: true, retryAfterMs: 0 })) };
});

const { getDb } = await import("@/db/client");
const { redirect } = await import("next/navigation");
const { createBookingParty } = await import("@/db/bookings/bookings");
const { checkRateLimit, RATE_LIMITS } = await import("@/lib/platform/rate-limit");
const { bookSpot, joinWaitlist } = await import("./actions");
const { cookies } = await import("next/headers");
const { sentry } = await import("@/features/platform/sentry-server");
const { consumeBookingHandoff } = await import("@/features/bookings/booking-handoff");
const { recordLeadBookerLocale } = await import("./_lib/record-lead-booker-locale");
const { after } = await import("next/server");
const { sendJoinMail } = await import("./send-join-mail");
const { issueReturningDiverReceiptForBooking } = await import(
  "./_lib/issue-returning-diver-receipt"
);

/**
 * A free departure three days out on the suite's frozen clock: no per-diver
 * price means no Stripe lookup and no gear step, and D18's window is open.
 */
async function freeDeparture(db: AppDb, shopId: string, capacity = 12) {
  vi.mocked(getDb).mockResolvedValue(db);
  const now = nowDate();
  const trip = await createTrip(db, {
    shopId,
    title: "Free Two-Tank",
    startsAt: new Date(now.getTime() + 72 * HOUR_MS),
    endsAt: new Date(now.getTime() + 76 * HOUR_MS),
    capacity,
    plannedDives: 2,
  });
  if (!trip) throw new Error("test trip could not be created");
  return trip.id;
}

/**
 * One submission. `level` is written into the field name the form used to
 * render — these are hand-crafted posts by construction now, which is the
 * whole point of asserting on them.
 */
function submission(
  party: Array<{ email: string; level?: string; agency?: string; number?: string }>,
): FormData {
  const form = new FormData();
  form.set("partySize", String(party.length));
  party.forEach((member, index) => {
    form.set(`fullName-${index}`, `Diver ${index}`);
    form.set(`email-${index}`, member.email);
    if (member.level) form.set(`certificationLevel-${index}`, member.level);
    if (member.agency) form.set(`certificationAgency-${index}`, member.agency);
    if (member.number) form.set(`certificationNumber-${index}`, member.number);
  });
  return form;
}

/** Run the action; a successful booking ends in a redirect, which the mock throws. */
async function post(shopSlug: string, tripId: string, form: FormData, embed = false) {
  try {
    return await bookSpot({ shopSlug, tripId, embed }, {}, form);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("REDIRECT:")) return null;
    throw error;
  }
}

/** The seats on `tripId`, each with the email of the person it is for. */
async function seats(db: AppDb, tripId: string) {
  return db
    .select({
      personId: bookings.personId,
      email: peopleWithRemoved.email,
      diveIntent: bookings.diveIntent,
      reEntryAsk: bookings.reEntryAsk,
      minorDeclaredAt: bookings.minorDeclaredAt,
      declaredAge: bookings.declaredAge,
    })
    .from(bookings)
    .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, bookings.personId))
    .where(eq(bookings.tripId, tripId));
}

function bookingRateLimitCalls(): number {
  return vi.mocked(checkRateLimit).mock.calls.filter(([, config]) => config === RATE_LIMITS.booking)
    .length;
}

afterEach(() => {
  capabilityIssueHook.beforeIssue = null;
  vi.clearAllMocks();
});

describe("the booking form's certification fields", () => {
  it("carries no declaration into the booking, however many a post claims", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);

    await post(
      shop.slug,
      tripId,
      submission([
        { email: "booker@example.com", level: "rescue", agency: "padi", number: "RS-1" },
        { email: "victim@example.com", level: "instructor", agency: "ssi", number: "IN-2" },
      ]),
    );

    const [, requests] = vi.mocked(createBookingParty).mock.calls[0] ?? [];
    expect(requests).toHaveLength(2);
    for (const request of requests ?? []) {
      expect(request.declared).toBeUndefined();
      // And the gate is not softened on the strength of an answer nobody gave:
      // `advise` was earned by the form warning a diver as they answered.
      expect(request.admissionGate).toBeUndefined();
    }
    // Both seats exist, and nothing an anonymous submitter typed reached a
    // card on either person's record.
    const booked = await seats(db, tripId);
    expect(booked.map((seat) => seat.email).sort()).toEqual([
      "booker@example.com",
      "victim@example.com",
    ]);
    const cardRows = await db
      .select({ id: cards.id })
      .from(cards)
      .where(
        and(
          eq(cards.shopId, shop.id),
          eq(cards.kind, "level"),
          inArray(
            cards.personId,
            booked.map((seat) => seat.personId),
          ),
        ),
      );
    expect(cardRows).toEqual([]);
  });

  it("costs one token per submission, not one per claim", async () => {
    // The count-scaled charge existed to price the declaration writes a
    // booking could make. With none to write, what is left is the protection
    // against repeated empty submissions.
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);

    await post(
      shop.slug,
      tripId,
      submission(
        ["one", "two", "three", "four", "five", "six"].map((name) => ({
          email: `${name}@example.com`,
          level: "rescue",
        })),
      ),
    );

    expect(bookingRateLimitCalls()).toBe(1);
  });

  it("still refuses a submission the per-IP bucket has run out for", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, retryAfterMs: 1_000 });

    const state = await post(shop.slug, tripId, submission([{ email: "spray@example.com" }]));

    expect(state?.error).toBeTruthy();
    // Refused before the seats are taken, not after.
    expect(await seats(db, tripId)).toEqual([]);
  });
});

/**
 * **The two optional questions are not asked here** (ADR 20260904-reef-all-the-way-down, moved
 * 2026-09-06).
 *
 * "What's this dive for?" and the three offers under it were posted from this
 * form and written onto the lead's row until both moved to `/ready/<token>`,
 * which asks them after the sale, of the diver whose seat it is. A
 * hand-crafted post carrying either field is *ignored* rather than refused or,
 * worse, written: this form is anonymous, so a fabricated answer must never
 * reach a booking and must never cost anybody a seat either.
 */
describe("what this dive is for, and what would help", () => {
  it("ignores both fields when a hand-crafted post carries them", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);
    const form = submission([{ email: "booker@example.com" }]);
    form.set("diveIntent", "easing_back");
    form.set("reEntryAsk", "deck_word");

    const state = await post(shop.slug, tripId, form);

    expect(state?.fieldErrors).toBeUndefined();
    const [seat] = await seats(db, tripId);
    expect(seat).toMatchObject({ diveIntent: null, reEntryAsk: null });
  });
});

/**
 * **"Under 18", per member** (after H-20260730-minimum-age-gate-data): the box beside
 * a member's name reaches that member's seat and no other.
 */
describe("the Under 18 box", () => {
  it("marks only the seat whose box was ticked", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);
    const form = submission([{ email: "parent@example.com" }, { email: "kid@example.com" }]);
    form.set("minor-1", "on");

    await post(shop.slug, tripId, form);

    const booked = await seats(db, tripId);
    const marked = Object.fromEntries(
      booked.map((seat) => [seat.email, seat.minorDeclaredAt !== null]),
    );
    expect(marked).toEqual({ "parent@example.com": false, "kid@example.com": true });
  });
});

/** The age beside "Under 18" informs the crew; no value of it refuses a booking. */
describe("the age beside Under 18", () => {
  async function bookKid(age: string | null, ticked = true) {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);
    const form = submission([{ email: "parent@example.com" }, { email: "kid@example.com" }]);
    if (ticked) form.set("minor-1", "on");
    if (age !== null) form.set("age-1", age);
    const state = await post(shop.slug, tripId, form);
    const booked = await seats(db, tripId);
    return { state, kid: booked.find((seat) => seat.email === "kid@example.com") };
  }

  it("carries a typed age to that seat, with the guardian flag unchanged", async () => {
    const { state, kid } = await bookKid("12");
    expect(state?.error).toBeUndefined();
    expect(kid).toMatchObject({ declaredAge: 12 });
    expect(kid?.minorDeclaredAt).not.toBeNull();
  });

  it("books the same with no age, a word, or an adult's number", async () => {
    for (const age of [null, "", "twelve", "40", "-3", "12.5"]) {
      const { state, kid } = await bookKid(age);
      expect(state?.error).toBeUndefined();
      expect(kid?.declaredAge).toBeNull();
      expect(kid?.minorDeclaredAt).not.toBeNull();
    }
  });

  it("is ignored when Under 18 is not ticked, so an adult's booking is unchanged", async () => {
    const { kid } = await bookKid("12", false);
    expect(kid).toMatchObject({ declaredAge: null, minorDeclaredAt: null });
  });
});

/**
 * **The wait list takes a name and an email, nothing else** (security review of layer 2). The panel
 * asks no phone,
 * so a number posted by hand was never given under the SMS consent's words
 * (H-20260724-channel-sends-booking-waiver) and must not reach the person row staff text from.
 */
describe("joining the wait list", () => {
  it("stores no phone a hand-crafted post carries", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id, 1);
    await post(shop.slug, tripId, submission([{ email: "seated@example.com" }]));

    const form = submission([{ email: "waiting@example.com" }]);
    form.set("phone", "+1 305 555 0142");
    await expect(
      joinWaitlist({ shopSlug: shop.slug, tripId, embed: false }, {}, form),
    ).rejects.toThrow(/REDIRECT:.*\?interest=/);

    const [joiner] = await db
      .select({ phone: peopleWithRemoved.phone })
      .from(peopleWithRemoved)
      .where(
        and(
          eq(peopleWithRemoved.shopId, shop.id),
          eq(peopleWithRemoved.email, "waiting@example.com"),
        ),
      );
    expect(joiner).toBeDefined();
    expect(joiner?.phone).toBeNull();
  });

  // diver-public-12: a refusal answers in place, so the typed name and email
  // stay on the form, as a refused booking's do.
  it("answers a bad email in place, pointing at the field, instead of redirecting", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id, 1);
    await post(shop.slug, tripId, submission([{ email: "seated@example.com" }]));

    const form = submission([{ email: "not-an-email" }]);
    const state = await joinWaitlist({ shopSlug: shop.slug, tripId, embed: false }, {}, form);
    expect(state.error).toBeTruthy();
    expect(state.fieldErrors?.["email-0"]).toBeTruthy();
  });

  it("answers a departure that opened up in place", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id, 2);
    const form = submission([{ email: "early@example.com" }]);
    const state = await joinWaitlist({ shopSlug: shop.slug, tripId, embed: false }, {}, form);
    expect(state.error).toBeTruthy();
    expect(state.fieldErrors).toBeUndefined();
  });
});

/**
 * **The page a booking lands on is not the page the email carries** (security
 * review of layer r5-4, F1). Whoever submits the form proved only that they
 * know a name and an address, so the link handed to their browser is minted
 * undelivered, and "Your days" (every other seat that person holds) waits for
 * the confirmation email's own link, which only the inbox on file receives.
 */
describe("the handoff a booking was opened through", () => {
  // A derived link carries dots; a shape check written for the
  // old dotless token silently skipped the consume, leaving it reusable.
  it("is consumed by the booking it carried", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);
    await post(shop.slug, tripId, submission([{ email: "first@example.com" }]));
    const [first] = await db.select().from(bookings).where(eq(bookings.tripId, tripId));
    const handoff = await issueBookingHandoff(db, { shopId: shop.id, bookingId: first?.id ?? "" });
    if (!handoff) throw new Error("expected a handoff");
    const form = submission([{ email: "second@example.com" }]);
    form.set("handoff", handoff.token);
    await post(shop.slug, tripId, form);
    expect(await readKnownDiver(db, { shopId: shop.id, token: handoff.token })).toBeNull();
  });
});

describe("the readiness link after booking", () => {
  it("redirects on an undelivered link and mails a delivered one", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);

    vi.mocked(after).mockClear();
    await post(shop.slug, tripId, submission([{ email: "regular@example.com" }]));
    // The confirmation goes out after the response (diver-public-07).
    for (const [task] of vi.mocked(after).mock.calls) {
      if (typeof task === "function") await task();
    }

    const landing = vi
      .mocked(redirect)
      .mock.calls.map(([path]) => String(path))
      .find((path) => path.startsWith("/ready/"));
    const token = landing?.slice("/ready/".length).split("?")[0];
    if (!token) throw new Error("the booking did not land on /ready");
    const opened = await verifyBookingCapability(db, { token, purpose: "readiness" });
    expect(opened?.delivered).toBe(false);

    const links = await db
      .select({ delivered: bookingCapabilities.delivered })
      .from(bookingCapabilities)
      .where(
        and(
          eq(bookingCapabilities.bookingId, opened?.bookingId ?? ""),
          eq(bookingCapabilities.purpose, "readiness"),
        ),
      );
    expect(links.map((link) => link.delivered).sort()).toEqual([false, true]);
  });

  it("lands a normal embed booking on its confirmed booking capability", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);

    await post(shop.slug, tripId, submission([{ email: "embed@example.com" }]), true);

    const landing = vi
      .mocked(redirect)
      .mock.calls.map(([path]) => String(path))
      .find((path) => path.startsWith(`/s/${shop.slug}/embed/trip/${tripId}?booking=`));
    const token = landing?.split("?booking=")[1]?.split("&")[0];
    if (!token) throw new Error("the embed booking did not land on its confirmation");
    expect(await verifyBookingCapability(db, { token, purpose: "confirm" })).toMatchObject({
      delivered: false,
    });
  });

  it("does not mint a redirect link if the booking is repointed after confirmation read", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);
    let repointed = false;
    // The booking is repointed after its confirmed subject has been read.
    let targetBookingId = "";
    capabilityIssueHook.beforeIssue = async ({ bookingId, purpose }) => {
      if (repointed || purpose !== "readiness") return;
      targetBookingId = bookingId;
      const [replacement] = await db
        .insert(peopleWithRemoved)
        .values({
          shopId: shop.id,
          fullName: "Replacement Diver",
          email: "replacement@example.com",
        })
        .returning({ id: peopleWithRemoved.id });
      if (!replacement) throw new Error("replacement person was not created");
      await db.update(bookings).set({ personId: replacement.id }).where(eq(bookings.id, bookingId));
      repointed = true;
    };

    await post(shop.slug, tripId, submission([{ email: "lead@example.com" }]));

    const links = await db
      .select({ id: bookingCapabilities.id, purpose: bookingCapabilities.purpose })
      .from(bookingCapabilities)
      .where(
        and(
          eq(bookingCapabilities.bookingId, targetBookingId),
          eq(bookingCapabilities.purpose, "readiness"),
        ),
      );
    expect(links).toEqual([]);
    expect(
      vi.mocked(redirect).mock.calls.some(([path]) => String(path).startsWith("/ready/")),
    ).toBe(false);
  });

  it("keeps the embed confirmation capability bound to the original trip and person", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);
    let repointed = false;
    capabilityIssueHook.beforeIssue = async ({ bookingId, purpose }) => {
      if (repointed || purpose !== "confirm") return;
      const [replacement] = await db
        .insert(peopleWithRemoved)
        .values({
          shopId: shop.id,
          fullName: "Replacement Diver",
          email: "replacement@example.com",
        })
        .returning({ id: peopleWithRemoved.id });
      if (!replacement) throw new Error("replacement person was not created");
      await db.update(bookings).set({ personId: replacement.id }).where(eq(bookings.id, bookingId));
      repointed = true;
    };

    await post(shop.slug, tripId, submission([{ email: "embed-lead@example.com" }]), true);

    const redirected = vi.mocked(redirect).mock.calls.map(([path]) => String(path));
    expect(redirected.some((path) => path.includes("?booking="))).toBe(false);
    expect(redirected.some((path) => path.startsWith("/ready/"))).toBe(false);
  });
});

/**
 * A hotel's link credits the seats booked through it, and only while the
 * shop's partner links are on (the Features page): off, the same cookie
 * books like any unreferred visit.
 */
describe("the partner-link credit", () => {
  async function bookWithPartnerCookie(on: boolean) {
    const { db, shop } = ctx;
    await db.update(shops).set({ partnerLinksEnabled: on }).where(eq(shops.id, shop.id));
    const tripId = await freeDeparture(db, shop.id);
    const jar = { get: () => ({ name: "diveday_ref", value: `${shop.slug}:harbor-hotel` }) };
    vi.mocked(cookies).mockImplementation((async () => jar) as unknown as typeof cookies);
    try {
      await post(shop.slug, tripId, submission([{ email: "partner-guest@example.com" }]));
    } finally {
      vi.mocked(cookies).mockImplementation((async () => ({
        get: () => undefined,
      })) as unknown as typeof cookies);
    }
    const [row] = await db
      .select({ referralSource: bookings.referralSource })
      .from(bookings)
      .where(eq(bookings.tripId, tripId));
    return row?.referralSource;
  }

  it("credits the partner while partner links are on", async () => {
    expect(await bookWithPartnerCookie(true)).toBe("harbor-hotel");
  });

  it("books with no credit while partner links are off", async () => {
    expect(await bookWithPartnerCookie(false)).toBeNull();
  });
});

describe("unnamed companion seats", () => {
  it("holds blank companions as distinct unconfirmed guests without adopting supplied emails", async () => {
    const { db, shop } = ctx;
    vi.mocked(getDb).mockResolvedValue(db);
    const tripId = await freeDeparture(db, shop.id);
    const form = submission([
      { email: "organizer4334@example.com" },
      { email: "companion4334@example.com" },
      { email: "companion4334@example.com" },
    ]);
    form.set("fullName-1", "");
    form.set("fullName-2", " ");
    expect(await post(shop.slug, tripId, form)).toBeNull();
    const rows = await db
      .select({
        name: peopleWithRemoved.fullName,
        email: peopleWithRemoved.email,
        held: bookings.identityUnconfirmedAt,
        bookedAs: bookings.identityBookedAs,
      })
      .from(bookings)
      .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, bookings.personId))
      .where(eq(bookings.tripId, tripId));
    expect(rows).toHaveLength(3);
    for (const number of [2, 3]) {
      expect(rows.find((row) => row.name === `Guest ${number}`)).toMatchObject({
        email: null,
        held: expect.any(Date),
        bookedAs: `Guest ${number}`,
      });
    }
  });
});

/**
 * **The Book tap never waits on the email provider** (diver-public-07). The
 * confirmation and the party's waivers go out after the response, through
 * `after()`, so a slow provider is never a hanging spinner.
 */
describe("the confirmation email", () => {
  it("goes out after the redirect, never before it", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);
    vi.mocked(redirect).mockClear();
    vi.mocked(after).mockClear();
    vi.mocked(sendJoinMail).mockClear();
    vi.mocked(sendJoinMail).mockImplementationOnce(() => new Promise(() => {}));

    // The provider never answers; the booking still lands.
    await expect(
      post(shop.slug, tripId, submission([{ email: "slow.mail@example.com" }])),
    ).resolves.toBeNull();
    const landed = vi.mocked(redirect).mock.calls.map(([path]) => String(path));
    expect(landed.some((path) => path.startsWith("/ready/"))).toBe(true);
    expect(sendJoinMail).not.toHaveBeenCalled();

    // The deferred work is the send.
    for (const [task] of vi.mocked(after).mock.calls) {
      if (typeof task === "function") void task();
    }
    expect(sendJoinMail).toHaveBeenCalledTimes(1);
  });

  it("opens the lead's release before the redirect, so the page she lands on can sign it", async () => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);
    vi.mocked(sendJoinMail).mockImplementationOnce(() => new Promise(() => {}));

    await post(shop.slug, tripId, submission([{ email: "sign.now@example.com" }]));
    const [seat] = await db
      .select({ id: bookings.id })
      .from(bookings)
      .where(eq(bookings.tripId, tripId));
    if (!seat) throw new Error("no seat was booked");
    const codes = (await getBookingReadiness(db, shop.id, seat.id))?.blockers.map((b) => b.code);
    expect(codes).toContain("waiver_pending");
    expect(codes).not.toContain("waiver_not_sent");
  });
});

describe("a failure after the seat is committed", () => {
  const steps = [
    ["consuming the handoff", () => vi.mocked(consumeBookingHandoff), "handoff"],
    ["recording the booker's locale", () => vi.mocked(recordLeadBookerLocale), "locale"],
    [
      "issuing the returning-diver receipt",
      () => vi.mocked(issueReturningDiverReceiptForBooking),
      "receipt",
    ],
  ] as const;

  it.each(steps)("still lands the booking when %s throws", async (_name, spy, step) => {
    const { db, shop } = ctx;
    const tripId = await freeDeparture(db, shop.id);
    const boom = new Error(`${step} failed`);
    vi.mocked(redirect).mockClear();
    vi.mocked(sentry.captureException).mockClear();
    spy().mockRejectedValueOnce(boom);
    const form = submission([{ email: `${step}@example.com` }]);
    form.set("handoff", `c1.${"a".repeat(22)}.${"b".repeat(43)}`);

    await expect(post(shop.slug, tripId, form)).resolves.toBeNull();

    expect(await seats(db, tripId)).toHaveLength(1);
    const landed = vi.mocked(redirect).mock.calls.map(([path]) => String(path));
    expect(landed.some((path) => path.startsWith("/ready/"))).toBe(true);
    expect(sentry.captureException).toHaveBeenCalledWith(
      boom,
      expect.objectContaining({ tags: expect.objectContaining({ booking_step: step }) }),
    );
  });
});
