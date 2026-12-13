import { describe, expect, it } from "vitest";
import {
  passwordChangedEmail,
  passwordResetEmail,
  verifyAccountEmail,
  welcomeEmail,
} from "./account-emails";
import {
  demoStartedAlertEmail,
  newAccountAlertEmail,
  setupRequestAlertEmail,
  usageCeilingAlertEmail,
} from "./platform-alert-emails";

describe("welcomeEmail", () => {
  it("names the shop and links to sign-in", () => {
    const email = welcomeEmail({
      locale: "en-US",
      ownerName: "Pat Diver",
      shopName: "Blue Mantis",
      signInUrl: "https://diveday.example/sign-in",
    });
    expect(email.subject).toContain("Blue Mantis");
    expect(email.text).toContain("https://diveday.example/sign-in");
    expect(email.html).toContain('href="https://diveday.example/sign-in"');
  });
});

describe("newAccountAlertEmail", () => {
  it("names the owner, their email, and the new shop", () => {
    const email = newAccountAlertEmail({
      ownerName: "Pat Diver",
      ownerEmail: "pat@example.com",
      shopName: "Blue Mantis",
      shopSlug: "blue-mantis",
    });
    expect(email.subject).toContain("Blue Mantis");
    expect(email.text).toContain("Pat Diver");
    expect(email.text).toContain("pat@example.com");
    expect(email.text).toContain("/shop/blue-mantis");
    expect(email.html).toContain("Blue Mantis");
  });

  it("escapes HTML in shop and owner names", () => {
    const email = newAccountAlertEmail({
      ownerName: '<script>alert("x")</script>',
      ownerEmail: "pat@example.com",
      shopName: "Blue Mantis",
      shopSlug: "blue-mantis",
    });
    expect(email.html).not.toContain("<script>");
  });
});

describe("demoStartedAlertEmail (docs ADR 20260805-demo-try-alerts)", () => {
  it("names the role, the funnel source, and the throwaway shop", () => {
    const email = demoStartedAlertEmail({
      shopSlug: "coral-cove-divers-a1b2c3",
      role: "captain",
      source: "pricing",
    });
    expect(email.subject).toContain("captain");
    expect(email.subject).toContain("pricing");
    expect(email.text).toContain("/shop/coral-cove-divers-a1b2c3");
    expect(email.html).toContain("captain");
  });

  it("carries nothing about the visitor — they never identified themselves", () => {
    // The guard that matters on this kind: it is an outbound message about an
    // anonymous person, so the body must be assemblable from the three fields
    // and nothing else. A future field carrying an IP, a user agent, or the
    // generated demo-owner email fails here first.
    const email = demoStartedAlertEmail({
      shopSlug: "coral-cove-divers-a1b2c3",
      role: "owner",
      source: "home-hero",
    });
    const body = `${email.subject}\n${email.text}\n${email.html}`;
    expect(body).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
    expect(body).not.toContain("@");
  });

  it("escapes a slug or source that somehow arrived with markup in it", () => {
    const email = demoStartedAlertEmail({
      shopSlug: '<script>alert("x")</script>',
      role: "diver",
      source: '<img src=x onerror="1">',
    });
    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toContain("<img");
  });
});

describe("usageCeilingAlertEmail (docs ADR 20260806-provider-usage-guardrails)", () => {
  const warning = {
    ceilingId: "vercel_spend",
    provider: "vercel",
    metric: "billed_cost",
    unit: "usd",
    level: "warn" as const,
    periodKey: "2026-08",
    value: 38.5,
    ceiling: 60,
    percent: 64,
    overflow: "bills_overage" as const,
  };

  it("says which ceiling, how far along, and for which period", () => {
    const email = usageCeilingAlertEmail(warning);
    expect(email.subject).toContain("vercel_spend");
    expect(email.subject).toContain("64%");
    expect(email.subject).toContain("2026-08");
    expect(email.text).toContain("38.5 of 60 usd");
    expect(email.html).toContain("vercel_spend");
  });

  it("distinguishes a warning from being over the line in the subject", () => {
    const over = usageCeilingAlertEmail({ ...warning, level: "over", value: 61, percent: 102 });
    expect(over.subject).not.toBe(usageCeilingAlertEmail(warning).subject);
    expect(over.subject).toContain("over ceiling");
  });

  it("distinguishes owner budget thresholds from unverified provider quota consequences", () => {
    const suspends = usageCeilingAlertEmail({
      ...warning,
      ceilingId: "neon_compute",
      provider: "neon",
      metric: "compute_unit_hours",
      unit: "compute_unit_hour",
      overflow: "suspends",
    });
    expect(suspends.text).toContain("suspends");
    expect(suspends.text).toContain("owner budget, not a verified provider quota");
    expect(suspends.text).not.toContain("At the ceiling");
    const drops = usageCeilingAlertEmail({ ...warning, overflow: "drops" });
    expect(drops.text).toContain("discards");
  });

  it("states that nothing was turned off, because nothing ever is", () => {
    // The alert-only posture, inherited from ADR 20260802-aws-cost-guardrails.
    // Somebody reading this at 7am must not have to wonder whether the site is
    // already down.
    const email = usageCeilingAlertEmail(warning);
    expect(email.text).toContain("Alert-only");
    expect(email.html).toContain("Alert-only");
  });

  it("carries no personal data — every field is a machine key or a number", () => {
    const email = usageCeilingAlertEmail(warning);
    const body = `${email.subject}\n${email.text}\n${email.html}`;
    expect(body).not.toContain("@");
    expect(body).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });

  it("escapes a ceiling id or provider that somehow arrived with markup in it", () => {
    const email = usageCeilingAlertEmail({
      ...warning,
      ceilingId: '<script>alert("x")</script>',
      provider: '<img src=x onerror="1">',
    });
    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toContain("<img");
  });

  it("renders a figure without locale separators, so no host setting can change it", () => {
    const email = usageCeilingAlertEmail({ ...warning, value: 1234.567, ceiling: 2000 });
    expect(email.text).toContain("1234.57 of 2000");
  });
});

describe("verifyAccountEmail", () => {
  const base = {
    locale: "en-US" as const,
    ownerName: "Pat Diver",
    verifyUrl: "https://diveday.example/verify/abc.def",
    expiresAt: new Date("2026-08-04T13:00:00.000Z"),
    timezone: "America/New_York",
  };

  it("links the confirmation and names when it expires", () => {
    const email = verifyAccountEmail(base);
    expect(email.text).toContain("https://diveday.example/verify/abc.def");
    expect(email.html).toContain('href="https://diveday.example/verify/abc.def"');
    expect(email.text).toContain("This link expires");
  });

  it("reassures a visitor who never signed up that they can ignore it", () => {
    const email = verifyAccountEmail(base);
    expect(email.text).toContain("you can ignore this");
  });
});

describe("passwordResetEmail", () => {
  const base = {
    locale: "en-US" as const,
    ownerName: "Pat Diver",
    resetUrl: "https://diveday.example/reset-password/abc.def",
    expiresAt: new Date("2026-08-01T14:00:00.000Z"),
    timezone: "America/New_York",
  };

  it("links the reset and notes it works once", () => {
    const email = passwordResetEmail(base);
    expect(email.text).toContain("https://diveday.example/reset-password/abc.def");
    expect(email.html).toContain('href="https://diveday.example/reset-password/abc.def"');
    expect(email.text).toContain("works once");
  });

  it("reassures someone who didn't request it that nothing changed", () => {
    const email = passwordResetEmail(base);
    expect(email.text).toContain("your password hasn’t changed");
  });
});

describe("passwordChangedEmail", () => {
  it("points a compromised recipient at requesting a new reset, not signing in — the old password no longer works for them", () => {
    const email = passwordChangedEmail({
      locale: "en-US",
      ownerName: "Pat Diver",
      forgotPasswordUrl: "https://diveday.example/forgot-password",
    });
    expect(email.text).toContain("https://diveday.example/forgot-password");
    expect(email.html).toContain('href="https://diveday.example/forgot-password"');
    expect(email.text).not.toContain("sign in and set a new password");
  });

  it("still reads well without a link when APP_HOST is unset", () => {
    const email = passwordChangedEmail({ locale: "en-US", ownerName: "Pat Diver" });
    expect(email.text).not.toContain("http");
    expect(email.text).toContain("request a new password");
  });
});

describe("setupRequestAlertEmail (ADR 20261007-setup-request-form)", () => {
  const request = {
    shopName: "Reef <Line> Divers",
    region: "Key Largo",
    runsBoat: true,
    currentSystem: "booking_system" as const,
    contactName: "Ana Ruiz",
    contactEmail: "ana@reefline.example",
    source: "pricing",
    requestLocale: "es-ES",
  };

  it("lays out what a first reply needs, and leaves out a phone nobody gave", () => {
    const email = setupRequestAlertEmail(request);
    expect(email.subject).toBe("Set-up request: Reef <Line> Divers (Key Largo)");
    expect(email.text).toContain("Runs: boat dives");
    expect(email.text).toContain("Uses today: a booking system");
    expect(email.text).toContain("Email (unverified): ana@reefline.example");
    expect(email.text).toContain("From: pricing");
    expect(email.text).not.toContain("Phone:");
    expect(setupRequestAlertEmail({ ...request, contactPhone: "+1 305 555 0100" }).text).toContain(
      "Phone: +1 305 555 0100",
    );
  });

  it("carries the setup link with what it opens and who to send it to, when there is one", () => {
    const url = "https://dive.day/onboard?setup=AbC_123";
    const email = setupRequestAlertEmail({
      ...request,
      setupUrl: url,
      setupUrlExpiresAt: new Date("2026-10-23T12:00:00Z"),
    });
    expect(email.text).toContain(`Setup link: ${url}`);
    expect(email.text).toContain("for one shop, once, until 2026-10-23 (UTC)");
    expect(email.text).toContain("Send it only to someone you have spoken to.");
    expect(email.html).toContain(`href="${url}"`);
    expect(setupRequestAlertEmail(request).text).not.toContain("Setup link");
  });

  it("escapes everything the requester typed", () => {
    const email = setupRequestAlertEmail(request);
    expect(email.html).toContain("Reef &lt;Line&gt; Divers");
    expect(email.html).not.toContain("<Line>");
  });
});
