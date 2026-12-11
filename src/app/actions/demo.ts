"use server";

import { APIError } from "better-auth/api";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { auth, getAuth } from "@/db/accounts/auth";
import { getDb } from "@/db/client";
import { isDemoShopWithDemoOwnerOrCaptainAccount } from "@/db/demo/demo-account-guard";
import { DemoSightingCleanupBlocked } from "@/db/demo/demo-sighting-guard";
import { demoRoleEmail } from "@/db/people/people";
import { resetDemoSchedule } from "@/db/seed";
import { dismissDemoStarts, getShopById, getShopBySlug } from "@/db/shop-setup/shops";
import {
  findPreview,
  previewDayIsStale,
  previewIdFrom,
  previewIsOpen,
  previewPath,
  recordPreviewOpen,
} from "@/features/demo/demo-preview";
import {
  DEMO_SEAT_COOKIE,
  DEMO_SEAT_MAX_AGE_SECONDS,
  isDemoSeatFor,
  signDemoSeat,
} from "@/features/demo/demo-seat";
import { demoStartDeparture, demoStartFrom } from "@/features/demo/demo-starts";
import { mintDemoShop } from "@/features/demo/demo-template";
import { isQuietDemoDevice, QUIET_DEMO_COOKIE } from "@/features/demo/quiet-demo-device";
import { defineAnswer } from "@/features/platform/server-action";
import { defineTokenAnswer, publicDoor } from "@/features/platform/token-action";
import { DEMO_BYPASS_PASSWORD } from "@/lib/demo/demo-bypass";
import { demoLandingFrom, demoLandingPath } from "@/lib/demo/demo-landings";
import { DEMO_ROLE_IDS, type DemoRoleId } from "@/lib/demo/demo-roles";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import { runtimeMode } from "@/lib/platform/runtime-mode";
import { publicSchedulePath } from "@/lib/public-site/public-routes";
import { eventSource } from "@/lib/reports/funnel";
import { nowDate } from "@/lib/time/clock";
// A plain module, deliberately not a second server action — see its own file
// comment: exporting it from here would publish it as an unauthenticated
// endpoint taking a caller-supplied shop slug.
import { createDemoEntryTiming } from "./demo-entry-timing";
import { announceDemoEntry } from "./demo-instrumentation";

const ENTERABLE_DEMO_ROLES: ReadonlySet<string> = new Set(DEMO_ROLE_IDS);

/**
 * Everything `switchDemoRoleAction` will look at — the enterable roles plus
 * `manager`, which the switcher offers and which resolves to the shop's owner.
 *
 * The action takes its `role` as a plain string from the caller and used to
 * cast it straight into `eq(personRoles.role, …)`. Anything outside the
 * `person_role` enum then reached Postgres as an invalid enum literal: a
 * driver error, an unhandled rejection, and a 500 out of an action that needs
 * no session at all. Checked membership first, refused the way the action
 * already handles a role nobody in the shop holds.
 */
const SWITCHABLE_DEMO_ROLES = new Set<string>([
  "owner",
  "manager",
  "instructor",
  "divemaster",
  "captain",
  "diver",
]);

/**
 * The request's headers for the demo's own in-process sign-in, minus the two
 * that name where the request came from.
 *
 * `signInDiveDayCredentials` refuses a browser `Origin` that is not the one
 * origin this deployment is configured for (`APP_HOST`), which is right for a
 * sign-in form and wrong here: the visitor reached this action on whatever
 * host they typed (a `www.` name, a platform alias), and Next has already
 * checked that the action request came from that same host. Forwarding the
 * origin made the demo refuse everyone not on the canonical host, with the
 * sign-in page's "That email and password don't match" for a demo that has no
 * password. Without both headers the call reads as the in-process call it is.
 */
async function demoSignInHeaders(): Promise<Headers> {
  const forwarded = new Headers(await headers());
  forwarded.delete("origin");
  forwarded.delete("sec-fetch-site");
  return forwarded;
}

/**
 * Leave this browser a seat in demo shop `shopId` (`src/features/demo/demo-seat.ts`): the
 * only proof the diver preview, which has no session, keeps of which shop it
 * may switch back to staff in.
 */
async function takeDemoSeat(shopId: string): Promise<void> {
  (await cookies()).set(DEMO_SEAT_COOKIE, signDemoSeat(shopId), {
    httpOnly: true,
    sameSite: "lax",
    secure: runtimeMode().secureCookies,
    path: "/",
    maxAge: DEMO_SEAT_MAX_AGE_SECONDS,
  });
}

/**
 * Where a demo door that could not open lands. It used to be `/sign-in?error=1`,
 * which told a prospect their password was wrong for a demo that has none; the
 * sign-in page words this one for the demo instead.
 */
const DEMO_UNAVAILABLE_PATH = "/sign-in?error=demo";

/**
 * A demo form submits a `source` tag and, from the in-demo role switcher, a
 * `role`; a marketing-page CTA sends only the tag, which defaults here to the
 * owner view it has always opened on.
 */
function requestedDemoRole(formData?: FormData): DemoRoleId {
  const raw = formData?.get("role");
  return typeof raw === "string" && ENTERABLE_DEMO_ROLES.has(raw) ? (raw as DemoRoleId) : "owner";
}

/**
 * One-click into the demo: mint a fresh, disposable demo shop with a generated
 * identity, then sign the visitor in and land on the view their role picked
 * (`role`, one of `DemoRoleId` — owner when the form sends none, the primary
 * CTA's long-standing behavior). Each visitor gets their own throwaway shop
 * rather than sharing the canonical fixture (ADR 20260724-per-visitor-demo-shops);
 * a reaper clears them after 7 days with no sign-in or staff input. Forms may carry a hidden `source` field naming
 * the page the click came from, and a hidden `landing` naming the staff page
 * the door was about (`src/lib/demo/demo-landings.ts`, a closed list) — a feature
 * page about the gear register opens the demo on the gear register rather
 * than on Today. A diver has no staff page to land on, so `landing` means
 * nothing to that role.
 */
export async function enterDemoAction(formData?: FormData) {
  // E2E servers use synthetic data and pipe stderr into CI. Phase labels and
  // durations contain no shop, account, request or person identifiers.
  const timing = createDemoEntryTiming(runtimeMode().e2eHarness);
  const role = requestedDemoRole(formData);
  const source = eventSource(formData?.get("source"));
  const landing = demoLandingFrom(formData?.get("landing"));

  // Each demo mints a whole seeded shop, so throttle per IP — the reaper bounds
  // total growth, this bounds the burst one visitor can drive.
  const ip = await clientIp();
  if (!(await checkRateLimit(rateLimitKey("demo-create", ip), RATE_LIMITS.demoCreate)).allowed) {
    redirect(DEMO_UNAVAILABLE_PATH);
  }

  const db = await getDb();
  timing?.mark("entry.preflight");
  // Retry once on the astronomically-rare generated-slug/email collision
  // (23505) so it degrades to a fresh identity rather than a 500 (security
  // review, minor). createDemoShop never redirects, so nothing here swallows a
  // NEXT_REDIRECT.
  let minted: { slug: string; ownerEmail: string } | null = null;
  for (let attempt = 0; attempt < 2 && !minted; attempt++) {
    try {
      minted = await mintDemoShop(db, { onTiming: timing?.record, defer: (work) => after(work) });
    } catch (err) {
      // Protected evidence leaves no safe slot to mint. Do not retry or count
      // a demo entry; the normal unavailable redirect runs after this loop.
      if (err instanceof DemoSightingCleanupBlocked) break;
      const isUniqueViolation = (err as { code?: string } | null)?.code === "23505";
      if (attempt === 0 && isUniqueViolation) continue;
      throw err;
    }
  }
  if (!minted) redirect(DEMO_UNAVAILABLE_PATH);
  timing?.mark("entry.mint-transaction");
  const { slug, ownerEmail } = minted;

  // Only now is the demo *entered*: the mint succeeded and this visitor has a
  // shop to look at. Counting it at the top of the action instead — where it
  // used to be — booked a throttled visitor and a failed mint as entries, which
  // is the one thing a funnel number must never do (it inflates the numerator
  // of every demo-to-trial ratio read off it). Deferred with after() for the
  // same reason the trial half is (src/app/onboard/actions.ts): a redirect the
  // visitor is waiting on must not queue behind a telemetry or mail round trip.
  //
  // Skipped whole for a browser the founder marked as his own
  // (src/features/demo/quiet-demo-device.ts): his own demo is neither news for his inbox
  // nor a prospect for the funnel.
  const quiet = isQuietDemoDevice((await cookies()).get(QUIET_DEMO_COOKIE)?.value);
  if (!quiet) after(() => announceDemoEntry({ slug, role, source }));

  const shop = await getShopBySlug(db, slug);
  if (shop) {
    await takeDemoSeat(shop.id);
  }

  timing?.mark("entry.shop-and-seat");
  // The diver pick previews the customer view — the public schedule needs no
  // sign-in at all, so it skips straight there instead of minting a session.
  if (role === "diver") {
    redirect(publicSchedulePath(slug));
  }

  let targetEmail = ownerEmail;
  if (role !== "owner") {
    // Every minted demo seeds exactly one instructor, divemaster, and captain
    // (src/db/seed/index.ts), so this always resolves in practice; the owner
    // fallback just means a picker click can never dead-end even if that changes.
    targetEmail = (shop ? await demoRoleEmail(db, shop.id, role) : null) ?? ownerEmail;
  }

  let pendingSignIn = false;
  try {
    const auth = await getAuth();
    const signedIn = await auth.api.signInDiveDayCredentials({
      body: { email: targetEmail, password: DEMO_BYPASS_PASSWORD },
      headers: await demoSignInHeaders(),
    });
    pendingSignIn = signedIn.pending;
  } catch (error) {
    if (error instanceof APIError) redirect(DEMO_UNAVAILABLE_PATH);
    throw error; // unexpected errors propagate
  }
  timing?.mark("entry.sign-in");
  if (pendingSignIn) redirect("/sign-in?error=two-factor");
  redirect(demoLandingPath(slug, role, landing));
}

/**
 * Open the demo shop built for one prospect (ADR 20261116-demo-previews): the
 * link's page posts its own id here from a browser, and the visitor lands on
 * Today as that shop's owner with nothing to type.
 *
 * **The post is the open.** A mail scanner requests the page and stops there
 * (`recordPreviewFetch`); reaching this action means a browser ran the page.
 * Real input inside the shop is counted separately, by the staff-activity
 * touch, and is the only one of the three the founder is mailed about.
 *
 * Anything that is not a live preview goes back to the link's page, which
 * says the preview has ended: an expired week, a shop the reaper has taken, an
 * id that never existed. The id is the caller's word, so it is throttled per IP
 * before it is looked up.
 *
 * The shop's history is built when the preview is made (`issuePreview`), so an
 * open on that same day only signs in and redirects. A first open on a later
 * day replays the seeded day first, so a link opened on day five shows this
 * morning's boats and not last week's. Later opens leave the shop as the
 * visitor left it. A browser the founder marked as his own enters without
 * being counted (`src/features/demo/quiet-demo-device.ts`).
 */
export async function enterPreviewAction(formData: FormData) {
  const id = previewIdFrom(formData.get("preview"));
  if (!id) redirect("/");

  const ip = await clientIp();
  if (!(await checkRateLimit(rateLimitKey("preview-open", ip), RATE_LIMITS.demoSwitch)).allowed) {
    redirect(DEMO_UNAVAILABLE_PATH);
  }

  const db = await getDb();
  const preview = await findPreview(db, id);
  const now = nowDate();
  if (!preview || !previewIsOpen(preview, now)) redirect(previewPath(id));
  const shop = await getShopBySlug(db, preview.shopSlug);
  // The id, not the slug: a later demo can draw a reaped preview's slug.
  if (!shop?.isDemo || shop.id !== preview.demoShopId) redirect(previewPath(id));
  const ownerEmail = await demoRoleEmail(db, shop.id, "owner");
  if (!ownerEmail) redirect(previewPath(id));

  const quiet = isQuietDemoDevice((await cookies()).get(QUIET_DEMO_COOKIE)?.value);
  if (!quiet) {
    try {
      await db.transaction(async (tx) => {
        const { first } = await recordPreviewOpen(tx, id, now);
        // The history was built with the preview; only a day that has
        // passed since is rebuilt, so a same-day open only signs in.
        if (first && previewDayIsStale(preview, now, shop.timezone)) {
          if (await isDemoShopWithDemoOwnerOrCaptainAccount(tx, shop.id)) {
            await resetDemoSchedule(tx, shop.id, "history");
          }
        }
      });
    } catch (error) {
      if (!(error instanceof DemoSightingCleanupBlocked)) throw error;
      redirect(DEMO_UNAVAILABLE_PATH);
    }
  }

  await takeDemoSeat(shop.id);

  let pendingSignIn = false;
  try {
    const instance = await getAuth();
    const signedIn = await instance.api.signInDiveDayCredentials({
      body: { email: ownerEmail, password: DEMO_BYPASS_PASSWORD },
      headers: await demoSignInHeaders(),
    });
    pendingSignIn = signedIn.pending;
  } catch (error) {
    if (error instanceof APIError) redirect(DEMO_UNAVAILABLE_PATH);
    throw error;
  }
  if (pendingSignIn) redirect("/sign-in?error=two-factor");
  redirect(demoLandingPath(shop.slug, "owner", null));
}

export const resetDemoAction = defineAnswer({
  gate: "staff",
  run: async ({ session, db }): Promise<never> => {
    const shop = await getShopById(db, session.user.shopId);
    let reset = false;
    if (shop?.isDemo) {
      try {
        reset = await db.transaction(async (tx) => {
          if (!(await isDemoShopWithDemoOwnerOrCaptainAccount(tx, shop.id))) return false;
          await resetDemoSchedule(tx, shop.id, "history");
          return true;
        });
      } catch (error) {
        if (!(error instanceof DemoSightingCleanupBlocked)) throw error;
      }
    }
    redirect(`/shop/${session.user.shopSlug}?reset=${reset ? "1" : "refused"}`);
  },
});

/**
 * Closes the demo banner's "Start here" strip for good. No session is asked for:
 * the strip shows on public pages too, the slug is the visitor's own demo, and
 * the worst a stranger can do with it is hide a hint.
 */
export const dismissDemoStartsAction = defineTokenAnswer({
  door: publicDoor(z.string()),
  run: async (shopSlug): Promise<void> => {
    const db = await getDb();
    const shop = await getShopBySlug(db, shopSlug);
    if (shop?.isDemo) await dismissDemoStarts(db, shop.id);
  },
});

/**
 * Switch the active session to a different demo role.
 * Works for both seeded and dynamically created trials.
 */
export const switchDemoRoleAction = defineTokenAnswer({
  door: publicDoor(z.tuple([z.string(), z.string(), z.string().optional()])),
  run: ([role, shopSlug, start]) => switchDemoRole(role, shopSlug, start),
});

async function switchDemoRole(role: string, shopSlug: string, start?: string): Promise<void> {
  // The slug is the caller's word, and every demo slug is three dictionary
  // words: throttle per IP before it is looked up, so the space cannot be
  // walked.
  const ip = await clientIp();
  if (!(await checkRateLimit(rateLimitKey("demo-switch", ip), RATE_LIMITS.demoSwitch)).allowed) {
    redirect("/");
  }

  const db = await getDb();
  const shop = await getShopBySlug(db, shopSlug);
  if (!shop?.isDemo) redirect("/");

  // A role this app has never heard of is the same non-event as a role nobody
  // in this shop holds: back to the shop, no query, no error page. It must not
  // become a Postgres enum error below (see `SWITCHABLE_DEMO_ROLES`).
  if (!SWITCHABLE_DEMO_ROLES.has(role)) redirect(`/shop/${shopSlug}`);

  if (role === "diver") {
    const session = await auth();
    // Only a browser already in this shop leaves with a seat in it; a stranger
    // previewing the diver view is still welcome to, without one.
    if (session?.user?.shopId === shop.id) await takeDemoSeat(shop.id);
    if (session) {
      try {
        const instance = await getAuth();
        await instance.api.signOut({ headers: await headers() });
      } catch (error) {
        if (error instanceof APIError) {
          redirect(publicSchedulePath(shopSlug));
        }
        throw error;
      }
    }
    // Nobody was signed in, so there was nothing to sign out of — an ordinary
    // navigation, and deliberately *outside* the `try`. `redirect()` unwinds by
    // throwing, and the `catch` above sorts throws by shape (`instanceof
    // APIError`): a redirect written inside was a refusal handed to error
    // handling that never asked for it. One edit to that catch and the diver
    // preview would have gone nowhere, silently (scripts/lint-rules/redirectInTry.grit).
    redirect(publicSchedulePath(shopSlug));
  } else {
    // A staff seat is only for somebody already in this shop: signed in here,
    // or holding the seat entering the demo or its diver preview left behind.
    // A session elsewhere, or none, cannot name a slug and become its owner.
    const session = await auth();
    const seated =
      session?.user?.shopId === shop.id ||
      isDemoSeatFor((await cookies()).get(DEMO_SEAT_COOKIE)?.value, shop.id);
    if (!seated) redirect("/");

    // Look the target person up by their role *within this shop* rather than by
    // hardcoded seed emails, so role-switching works on any seeded demo tenant
    // (not just Blue Mantis). owner/manager both resolve to the shop's owner.
    const lookupRole = (role === "owner" || role === "manager" ? "owner" : role) as
      | "owner"
      | "instructor"
      | "divemaster"
      | "captain";
    const targetEmail = await demoRoleEmail(db, shop.id, lookupRole);

    if (!targetEmail) {
      // No seeded person holds this role in this shop — no-op back to the shop
      // rather than failing a sign-in. (The banner also hides absent roles.)
      redirect(`/shop/${shopSlug}`);
    }

    let pendingSignIn = false;
    try {
      const auth = await getAuth();
      const signedIn = await auth.api.signInDiveDayCredentials({
        body: { email: targetEmail, password: DEMO_BYPASS_PASSWORD },
        headers: await demoSignInHeaders(),
      });
      pendingSignIn = signedIn.pending;
    } catch (error) {
      // A refusal is thrown, not redirected: the banner's catch passes every
      // redirect through as the success it usually is, so a refusal sent to
      // `?error=switch_failed` — a parameter no page read — said nothing at all.
      if (error instanceof APIError) {
        throw new Error("The demo sign-in refused the role switch.", { cause: error });
      }
      throw error;
    }
    if (pendingSignIn) redirect("/sign-in?error=two-factor");
    const destination = demoStartFrom(start);
    if (destination?.role === role) {
      const tripId = await demoStartDeparture(
        db,
        shop.id,
        role === "captain" ? targetEmail : undefined,
      );
      if (tripId)
        redirect(`/shop/${shopSlug}/trips/${tripId}${role === "captain" ? "/manifest" : ""}`);
      redirect(demoLandingPath(shopSlug, destination.role, destination.landing));
    }
    redirect(`/shop/${shopSlug}`);
  }
}
