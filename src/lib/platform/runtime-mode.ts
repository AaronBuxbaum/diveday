import { type Environment, liveEnvironment } from "./env";

/**
 * One answer to "is this the real thing?" for the e2e harness's switches. Fails closed: whenever
 * `DATABASE_URL` is set every harness field is off, whatever else is set.
 */
export type RuntimeMode = Readonly<{
  realDatabase: boolean;
  /** This process is the e2e fleet's own server: `DIVEDAY_E2E=1` with no database. */
  e2eHarness: boolean;
  frozenClockMs: number | null;
  /** The bearer secret is still required on top. */
  testRoutesOpen: boolean;
  /** The e2e capture run: photo URLs are swapped for the committed tile files. */
  capturePhotos: boolean;
  /** Tide answers from committed fixtures. Needs the harness opt-in or a non-production runtime. */
  syntheticFixtures: boolean;
  /** Fixture-ness is a property of the process, not of `is_demo`. */
  fixtureSignIn: boolean;
  /**
   * Off in a real deployment: a prospect's desk may be signed in to the real PADI Pros' Site, where
   * a check would type a made-up diver.
   */
  demoPadiChecks: boolean;
  /** Cookies a flow sets itself (locale, demo, party return) carry `Secure`: production, not the e2e fleet. */
  secureCookies: boolean;
  /** Session cookies (proxy, Better Auth) carry `Secure`: everything except the e2e fleet's HTTP loopback. */
  secureSessionCookies: boolean;
}>;

export function runtimeMode(env: Environment = liveEnvironment()): RuntimeMode {
  const realDatabase = Boolean(env.DATABASE_URL);
  if (realDatabase) {
    return Object.freeze({
      realDatabase,
      e2eHarness: false,
      frozenClockMs: null,
      testRoutesOpen: false,
      capturePhotos: false,
      syntheticFixtures: false,
      fixtureSignIn: false,
      demoPadiChecks: false,
      secureCookies: true,
      secureSessionCookies: true,
    });
  }
  const harness = env.DIVEDAY_E2E === "1";
  const clock = env.DIVEDAY_CLOCK ? Date.parse(env.DIVEDAY_CLOCK) : Number.NaN;
  return Object.freeze({
    realDatabase,
    e2eHarness: harness,
    frozenClockMs: Number.isNaN(clock) ? null : clock,
    // The e2e fleet serves a production build on purpose.
    testRoutesOpen: env.NODE_ENV !== "production" || harness,
    capturePhotos: harness,
    syntheticFixtures:
      (harness || env.NODE_ENV !== "production") && env.DIVEDAY_DISABLE_EXTERNAL_HTTP === "1",
    fixtureSignIn: harness,
    demoPadiChecks: true,
    secureCookies: env.NODE_ENV === "production" && !harness,
    secureSessionCookies: !harness,
  });
}
