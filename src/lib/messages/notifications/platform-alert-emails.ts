import type { DemoRoleId } from "@/lib/demo/demo-roles";
import { escapeHtml } from "@/lib/platform/html";
import { getMigrationGuide } from "@/lib/public-site/migration-guides";
import type { SetupCurrentSystem } from "@/lib/shop-setup/setup-requests";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import type { NotificationEmail } from "./email";

// i18n-exempt-file: the terminal renderer for outbound email — no downstream
// React component picks words for a sent message, so this file resolves its
// own text via diverTranslator against the recipient shop's locale rather
// than returning a code (docs ADR 20260731-notification-locale). Every
// dynamic value (names, titles, free text) is still escaped for the html
// body exactly as before; only the surrounding words are now translated.

type NewAccountAlertEmailInput = {
  ownerName: string;
  ownerEmail: string;
  shopName: string;
  shopSlug: string;
  nameFlagged?: true;
};

/**
 * Internal — lands in the founder's alert inbox, not a diver's or shop's, so
 * it stays English on purpose rather than following the shop's locale (docs
 * ADR 20260731-notification-locale): there is no shop-owner or diver
 * recipient here to speak to in their own language.
 */
export function newAccountAlertEmail(input: NewAccountAlertEmailInput): NotificationEmail {
  const owner = escapeHtml(input.ownerName);
  const email = escapeHtml(input.ownerEmail);
  const shop = escapeHtml(input.shopName);
  const slug = escapeHtml(input.shopSlug);
  // The name matched the brand and trust-word list (#2450): its mail goes out
  // as plain DiveDay until somebody looks and clears it.
  const flag =
    "Name flagged for review: this shop's mail is sent as plain DiveDay until a human clears it.";
  const flagText = input.nameFlagged ? `${flag}\n` : "";
  const flagHtml = input.nameFlagged ? `<p>${flag}</p>` : "";

  return {
    subject: `New shop: ${input.shopName}`,
    text: `${input.ownerName} (${input.ownerEmail}) just created "${input.shopName}" (/shop/${input.shopSlug}).\n${flagText}`,
    html: `<p><strong>${owner}</strong> (${email}) just created <strong>${shop}</strong> (<code>/shop/${slug}</code>).</p>${flagHtml}`,
  };
}

type DemoStartedAlertEmailInput = {
  shopSlug: string;
  role: DemoRoleId;
  source: string;
};

/**
 * Internal, English, and deliberately anonymous — the demo half of the same
 * founder alert `newAccountAlertEmail` sends for a new shop (docs ADR
 * 20260805-demo-try-alerts). There is nobody to address: a demo visitor never
 * identifies themselves, so this names the throwaway shop, the role they looked
 * through, and the marketing page that sent them, and nothing else. Every value
 * is still escaped, because `shopSlug` and `source` reach here as strings even
 * though both are generated or registry-clamped upstream.
 */
export function demoStartedAlertEmail(input: DemoStartedAlertEmailInput): NotificationEmail {
  const slug = escapeHtml(input.shopSlug);
  const role = escapeHtml(input.role);
  const source = escapeHtml(input.source);

  return {
    subject: `Demo tried: ${input.role} (from ${input.source})`,
    text: `Somebody opened the live demo as ${input.role}, from ${input.source}. Their shop is /shop/${input.shopSlug}.\n`,
    html: `<p>Somebody opened the live demo as <strong>${role}</strong>, from <strong>${source}</strong>. Their shop is <code>/shop/${slug}</code>.</p>`,
  };
}

type PreviewActiveAlertEmailInput = {
  prospectName: string;
  shopSlug: string;
  fetchCount: number;
  openCount: number;
};

/**
 * Internal and English, like `demoStartedAlertEmail` above: somebody is using
 * the preview built for their shop (ADR 20261116-demo-previews). The two
 * counts sit beside the news so the founder can tell a shop that came straight
 * in from one whose mail scanner fetched the link a dozen times first.
 */
export function previewActiveAlertEmail(input: PreviewActiveAlertEmailInput): NotificationEmail {
  const name = escapeHtml(input.prospectName);
  const slug = escapeHtml(input.shopSlug);
  const counts = `Link requested ${input.fetchCount} time(s), opened in a browser ${input.openCount} time(s).`;

  return {
    subject: `Preview in use: ${input.prospectName}`,
    text: `Somebody is using the preview built for ${input.prospectName}. Their shop is /shop/${input.shopSlug}.\n${counts}\n`,
    html: `<p>Somebody is using the preview built for <strong>${name}</strong>. Their shop is <code>/shop/${slug}</code>.</p><p>${counts}</p>`,
  };
}

type UsageCeilingAlertEmailInput = {
  ceilingId: string;
  provider: string;
  metric: string;
  unit: string;
  level: "warn" | "over";
  periodKey: string;
  value: number;
  ceiling: number;
  percent: number;
  overflow: "bills_overage" | "suspends" | "drops";
};

/**
 * What the provider does at this ceiling, in the founder's own words.
 *
 * The mapping lives here rather than in `@/lib/platform/cost-guardrails` on purpose:
 * the registry holds the code, this file — the terminal renderer — picks the
 * sentence, which is the same division `readinessStatusText` applies to every
 * status in the product.
 */
const overflowConsequence: Record<UsageCeilingAlertEmailInput["overflow"], string> = {
  bills_overage: "keeps serving and bills the overage",
  suspends: "suspends the resource until the period rolls over",
  drops: "silently discards whatever is over the line",
};

/** Two decimals is enough for dollars and for GiB; no locale, no separators. */
function usageFigure(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/**
 * A provider ceiling this deployment is approaching or past (docs ADR
 * 20260806-provider-usage-guardrails).
 *
 * Internal and English, exactly like `newAccountAlertEmail` and
 * `demoStartedAlertEmail` above: it lands in the founder's alert inbox, where
 * there is no shop or diver to address in their own language. It carries no
 * personal data of any kind — every field is a machine key or a number about
 * an invoice.
 *
 * The last line is not decoration. This alert exists on an explicitly
 * alert-only guardrail (ADR 20260802-aws-cost-guardrails set that posture for
 * AWS and this change mirrors it), and an operator reading a cost warning at
 * 7am should not have to wonder whether something already shut itself off.
 */
export function usageCeilingAlertEmail(input: UsageCeilingAlertEmailInput): NotificationEmail {
  const ceilingId = escapeHtml(input.ceilingId);
  const provider = escapeHtml(input.provider);
  const metric = escapeHtml(input.metric);
  const unit = escapeHtml(input.unit);
  const period = escapeHtml(input.periodKey);
  const value = usageFigure(input.value);
  const ceiling = usageFigure(input.ceiling);
  const headline = input.level === "over" ? "over ceiling" : "warning";
  const consequence = overflowConsequence[input.overflow];
  const reading = `${value} of ${ceiling} ${input.unit} (${input.percent}%)`;
  const readingHtml = `${escapeHtml(value)} of ${escapeHtml(ceiling)} ${unit} (${input.percent}%)`;

  return {
    subject: `Usage ${headline}: ${input.ceilingId} at ${input.percent}% (${input.periodKey})`,
    text: `${input.ceilingId} is at ${reading} for ${input.periodKey}.\n\nProvider: ${input.provider} / ${input.metric}.\nThis is an owner budget, not a verified provider quota. Confirm the account plan, resource and reset period. At a provider limit, the assumed consequence is that ${input.provider} ${consequence}.\n\nAlert-only: nothing has been disabled, throttled, or turned off.\n`,
    html: `<p><strong>${ceilingId}</strong> is at ${readingHtml} for ${period}.</p><p>Provider: <code>${provider}</code> / <code>${metric}</code>. This is an owner budget, not a verified provider quota. Confirm the account plan, resource and reset period. At a provider limit, the assumed consequence is that ${provider} ${consequence}.</p><p>Alert-only: nothing has been disabled, throttled, or turned off.</p>`,
  };
}

type SetupRequestAlertEmailInput = {
  shopName: string;
  region: string;
  runsBoat: boolean;
  runsShore?: boolean;
  runsPool?: boolean;
  currentSystem?: SetupCurrentSystem;
  /** A switching guide's slug, when the requester named their system. */
  currentSystemGuide?: string;
  contactName: string;
  contactEmail: string;
  contactPhone?: string;
  source: string;
  requestLocale: string;
  setupUrl?: string;
  setupUrlExpiresAt?: Date;
};

/** What the shop runs on today, in the founder's words. */
const currentSystemWords: Record<SetupCurrentSystem, string> = {
  paper: "paper",
  spreadsheet: "spreadsheets",
  booking_system: "a booking system",
  shop_software: "dive-shop software",
  other: "something else",
};

/** "boat dives, pool sessions": the boxes ticked, or "Not provided" for none. */
function runsWords(
  input: Pick<SetupRequestAlertEmailInput, "runsBoat" | "runsShore" | "runsPool">,
) {
  const ticked = [
    input.runsBoat ? "boat dives" : null,
    input.runsShore ? "shore dives" : null,
    input.runsPool ? "pool sessions" : null,
  ].filter(Boolean);
  return ticked.length > 0 ? ticked.join(", ") : "Not provided";
}

/** "a booking system, FareHarbor": the answer, then the system when one was named. */
function usesToday(system: SetupCurrentSystem, guide: string | undefined): string {
  const named = guide ? getMigrationGuide(guide)?.competitor : undefined;
  return named ? `${currentSystemWords[system]}, ${named}` : currentSystemWords[system];
}

/**
 * A shop asked to be set up (ADR 20261007-setup-request-form). To the
 * onboarding inbox, internal and English like the founder alerts above, laid
 * out as the facts a first reply needs: who, where, what they run, what they use
 * now, and how to reach them. Every value the requester typed is escaped.
 */
export function setupRequestAlertEmail(input: SetupRequestAlertEmailInput): NotificationEmail {
  const lines: Array<[string, string]> = [
    ["Shop", input.shopName],
    ["Where", input.region],
    ["Runs", runsWords(input)],
    [
      "Uses today",
      input.currentSystem
        ? usesToday(input.currentSystem, input.currentSystemGuide)
        : "Not provided",
    ],
    ["Name", input.contactName],
    // Typed by whoever filled the form; nothing has proved they own it.
    ["Email (unverified)", input.contactEmail],
    ...(input.contactPhone ? [["Phone", input.contactPhone] as [string, string]] : []),
    ["Language", input.requestLocale],
    ["From", input.source],
  ];
  // The link opens the sign-up form for one shop, once (ADR
  // 20261009-single-use-setup-links). Said in the mail because whoever typed
  // the address is unverified: the mail sets no Reply-To (issue 2834), and a
  // reply or forward that quotes the link hands it to whoever receives it.
  const link = input.setupUrl
    ? {
        text: `Setup link: ${input.setupUrl}`,
        note: `It opens the sign-up form for one shop, once${
          input.setupUrlExpiresAt
            ? `, until ${calendarDateInTimezone(input.setupUrlExpiresAt, "UTC")} (UTC)`
            : ""
        }. Send it only to someone you have spoken to.`,
      }
    : null;
  return {
    subject: `Set-up request: ${input.shopName} (${input.region})`,
    text: `${lines.map(([label, value]) => `${label}: ${value}`).join("\n")}\n${
      link ? `\n${link.text}\n${link.note}\n` : ""
    }`,
    html: `<p>${lines.map(([label, value]) => `${label}: <strong>${escapeHtml(value)}</strong>`).join("<br>")}</p>${
      link
        ? `<p><a href="${escapeHtml(input.setupUrl ?? "")}">Open the setup form</a><br>${escapeHtml(link.note)}</p>`
        : ""
    }`,
  };
}
