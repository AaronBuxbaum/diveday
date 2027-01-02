import { escapeHtml } from "@/lib/platform/html";
import type { ShopMilestone } from "@/lib/reports/founder-metrics";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { publicAppUrl } from "./app-url";
import type { NotificationEmail } from "./email";

export type FounderDigestEmailInput = {
  weekStart: CalendarDate;
  weekEnd: CalendarDate;
  diveDays: number;
  diveDayShops: number;
  visitors: Array<{ source: string; count: number }>;
  demoEntries: Array<{ source: string; count: number }>;
  setupRequests: Array<{ source: string; count: number }>;
  unnotifiedSetupRequests: number;
  inboxDrafts: { used: number; edited: number; discarded: number };
  stalls: Array<{
    shopName: string;
    shopSlug: string;
    lastReached: ShopMilestone;
    since: CalendarDate;
    waitingFor: ShopMilestone;
  }>;
  bounces: {
    total: number;
    lines: Array<{
      occurredAt: Date;
      event: "bounce" | "complaint";
      recipient: string;
      bounceType: string | null;
      bounceSubType: string | null;
      smtpStatus: string | null;
      complaintType: string | null;
      kind: string | null;
      purpose: string | null;
      shopName: string | null;
      shopSlug: string | null;
      sentByName: string | null;
    }>;
  };
};

/**
 * One bounce as the founder reads it: when (UTC), the masked address, why,
 * which email, the shop, who sent it.
 */
function bounceLine(line: FounderDigestEmailInput["bounces"]["lines"][number]): string {
  const why =
    line.event === "complaint"
      ? `complaint${line.complaintType ? ` (${line.complaintType})` : ""}`
      : [
          [line.bounceType, line.bounceSubType].filter(Boolean).join(" / ") || "bounce",
          line.smtpStatus,
        ]
          .filter(Boolean)
          .join(", ");
  const email = line.kind
    ? `${line.kind}${line.purpose ? ` (${line.purpose})` : ""}`
    : "unknown email";
  const shop = line.shopName ? `${line.shopName} (/shop/${line.shopSlug})` : "no shop";
  const by = line.sentByName ? `sent by ${line.sentByName}` : "sent automatically";
  const at = `${line.occurredAt.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return `${at}: ${maskedAddress(line.recipient)}, ${why}. ${email}, ${shop}, ${by}`;
}

/**
 * `no***@example.com`: enough to recognize a typo'd domain or a pattern, not
 * the address itself. A mailbox outlives the table's 90 days and any erasure,
 * so the full address stays in `email_bounces`, where both reach it.
 */
function maskedAddress(address: string): string {
  const at = address.lastIndexOf("@");
  if (at <= 0) return "***";
  return `${address.slice(0, Math.min(2, at))}***${address.slice(at)}`;
}

/** Each activation step as the founder reads it. */
const milestoneWords: Record<ShopMilestone, string> = {
  shop_created: "shop created",
  first_departure: "first departure",
  first_public_booking: "first public booking",
  first_signed_waiver: "first signed waiver",
  first_roll_call: "first roll call",
  first_paid_month: "first paid month",
};

/**
 * The founder's Monday digest (ADR 20261007-founder-metrics). Internal and
 * English. Five short sections in a fixed order — the north star, the demo,
 * set-up requests, stalled shops, bounced email — each saying "none" rather than vanishing,
 * so a quiet week reads as quiet rather than as a broken mail. Dates are
 * calendar dates printed as they are: no zone to name, because a week of
 * shops' own local days has none.
 */
/**
 * Whether Claude's reply drafts earn their place: of the replies sent from a draft, how many went
 * out as drafted or lightly edited, and how many kept little of it.
 */
function inboxDraftsSection(drafts: FounderDigestEmailInput["inboxDrafts"]): {
  title: string;
  lines: string[];
} {
  const sent = drafts.used + drafts.edited + drafts.discarded;
  if (sent === 0) return { title: "Inbox drafts: none sent", lines: [] };
  const share = Math.round(((drafts.used + drafts.edited) / sent) * 100);
  return {
    title: `Inbox drafts: ${share}% of ${sent} sent as drafted or with light edits`,
    lines: [
      `${drafts.used} as drafted, ${drafts.edited} edited, ${drafts.discarded} mostly rewritten`,
    ],
  };
}

export function founderDigestEmail(input: FounderDigestEmailInput): NotificationEmail {
  const total = (rows: Array<{ count: number }>) => rows.reduce((sum, row) => sum + row.count, 0);
  const bySource = (rows: Array<{ source: string; count: number }>) =>
    rows.map((row) => `${row.source}: ${row.count}`);

  const sections: Array<{ title: string; lines: string[] }> = [
    {
      title: `North star: ${input.diveDays} dive ${input.diveDays === 1 ? "day" : "days"} run end to end`,
      lines:
        input.diveDays > 0
          ? [`across ${input.diveDayShops} ${input.diveDayShops === 1 ? "shop" : "shops"}`]
          : [],
    },
    {
      title: `Visitors: ${total(input.visitors)}`,
      lines: bySource(input.visitors),
    },
    {
      title: `Demo entries: ${total(input.demoEntries)}`,
      lines: bySource(input.demoEntries),
    },
    {
      title: `Set-up requests: ${total(input.setupRequests)}`,
      lines: [
        ...bySource(input.setupRequests),
        ...(input.unnotifiedSetupRequests > 0
          ? [
              `${input.unnotifiedSetupRequests} never reached the onboarding inbox; read setup_requests`,
            ]
          : []),
      ],
    },
    inboxDraftsSection(input.inboxDrafts),
    {
      title: `Stalled shops: ${input.stalls.length}`,
      lines: input.stalls.map(
        (stall) =>
          `${stall.shopName} (/shop/${stall.shopSlug}): ${milestoneWords[stall.lastReached]} on ${stall.since}, waiting for ${milestoneWords[stall.waitingFor]}`,
      ),
    },
    {
      title: `Bounced or complained email: ${input.bounces.total}`,
      lines: [
        ...input.bounces.lines.map(bounceLine),
        ...(input.bounces.total > input.bounces.lines.length
          ? [`and ${input.bounces.total - input.bounces.lines.length} more; read email_bounces`]
          : []),
      ],
    },
  ];

  const text = sections
    .map(({ title, lines }) => [title, ...lines.map((line) => `  ${line}`)].join("\n"))
    .join("\n\n");
  const html = sections
    .map(
      ({ title, lines }) =>
        `<p><strong>${escapeHtml(title)}</strong>${lines.map((line) => `<br>${escapeHtml(line)}`).join("")}</p>`,
    )
    .join("");

  const health = `${publicAppUrl()}/platform`;
  return {
    subject: `DiveDay week of ${input.weekStart}: ${input.diveDays} dive ${input.diveDays === 1 ? "day" : "days"}`,
    // i18n-exempt: mail to DiveDay's own founder, one reader who reads English
    text: `Week of ${input.weekStart} to ${input.weekEnd}\n\n${text}\n\nAnalytics: ${health}/analytics\nPlatform health: ${health}\n`,
    html: `<p>Week of ${escapeHtml(input.weekStart)} to ${escapeHtml(input.weekEnd)}</p>${html}<p><a href="${escapeHtml(`${health}/analytics`)}">Analytics</a></p><p><a href="${escapeHtml(health)}">Platform health</a></p>`,
  };
}
