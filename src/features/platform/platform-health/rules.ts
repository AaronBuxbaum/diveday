import { toEmail } from "@/lib/people/email";
import { SCHEDULED_JOBS } from "@/lib/platform/deployment-config";

export const PLATFORM_SIGNALS = [
  "last_dump",
  "restore_drill",
  "cloudwatch_alarms",
  "sentry_issues",
  "pending_approvals",
  "critical_advisories",
  "scheduled_workflows",
  "infra_drift",
] as const;

export type PlatformSignalId = (typeof PLATFORM_SIGNALS)[number];

const SIGNAL_REASONS = ["not_connected", "unreadable", "never", "late"] as const;
export type SignalReason = (typeof SIGNAL_REASONS)[number];

/** What one look at a signal found. `asOf` is when the thing itself last happened. */
export type SignalReading = {
  readonly ok: boolean;
  readonly asOf: Date | null;
  readonly count: number | null;
  readonly reason: SignalReason | null;
};

export type StoredSignal = {
  readonly id: string;
  readonly ok: boolean;
  readonly asOf: Date | null;
  readonly count: number | null;
  readonly reason: string | null;
  readonly checkedAt: Date;
};

export type PlatformHealthRow = {
  readonly ok: boolean;
  readonly date: Date | null;
  readonly count: number | null;
  readonly reason: SignalReason | null;
};

export type PlatformHealth = {
  readonly red: number;
  readonly checkedAt: Date | null;
  readonly signals: readonly (PlatformHealthRow & { readonly id: PlatformSignalId })[];
  readonly crons: readonly (PlatformHealthRow & { readonly name: string })[];
};

const HOUR = 60 * 60_000;
export const DAY = 24 * HOUR;

/** The weekly read may land a day late before its own readings stop counting. */
const READING_EXPIRES_AFTER = 8 * DAY;

export const NOT_CONNECTED: SignalReading = {
  ok: false,
  asOf: null,
  count: null,
  reason: "not_connected",
};

export const UNREADABLE: SignalReading = { ...NOT_CONNECTED, reason: "unreadable" };

/** Something that should have happened within `allowed`. */
export function freshness(asOf: Date | null, allowed: number, now: Date): SignalReading {
  if (!asOf) return { ok: false, asOf: null, count: null, reason: "never" };
  const late = now.getTime() - asOf.getTime() > allowed;
  return { ok: !late, asOf, count: null, reason: late ? "late" : null };
}

/** Something there should be none of. */
export function noneOpen(count: number, asOf: Date): SignalReading {
  return { ok: count === 0, asOf, count, reason: null };
}

export function cronSignalId(name: string): string {
  return `cron:${name}`;
}

/** The longest a schedule stays quiet between two runs, plus room for a late start. */
export function cronAllowance(schedule: string): number {
  const [, hour = "*", dayOfMonth = "*", , dayOfWeek = "*"] = schedule.split(" ");
  const slack = 4 * HOUR;
  if (/^[\d,]+$/.test(dayOfMonth)) return 31 * DAY + slack;
  if (/^\d+$/.test(dayOfWeek)) return 7 * DAY + slack;
  if (dayOfWeek !== "*") return 5 * DAY + slack;
  if (dayOfMonth !== "*") return 2 * DAY + slack;
  const everyHours = /^\*\/(\d+)$/.exec(hour)?.[1];
  return (everyHours ? Number(everyHours) * HOUR : DAY) + slack;
}

function toReason(value: string | null): SignalReason | null {
  return SIGNAL_REASONS.find((reason) => reason === value) ?? null;
}

/**
 * The page's answer, from what is stored. A signal nobody has read is red. `off` names jobs whose
 * feature is not set up here: they do nothing by design, so they get no row.
 */
export function platformHealth(
  stored: readonly StoredSignal[],
  now: Date,
  off: readonly string[] = [],
): PlatformHealth {
  const byId = new Map(stored.map((signal) => [signal.id, signal]));
  const signals = PLATFORM_SIGNALS.map((id) => {
    const found = byId.get(id);
    if (!found) return { id, ok: false, date: null, count: null, reason: "never" as const };
    const expired = now.getTime() - found.checkedAt.getTime() > READING_EXPIRES_AFTER;
    return {
      id,
      ok: found.ok && !expired,
      date: found.asOf,
      count: found.count,
      reason: expired ? ("late" as const) : toReason(found.reason),
    };
  });
  const scheduled = SCHEDULED_JOBS.filter(({ name }) => !off.includes(name)).map(
    ({ name, schedule }) => {
      const asOf = byId.get(cronSignalId(name))?.asOf ?? null;
      const { ok, reason } = freshness(asOf, cronAllowance(schedule), now);
      return { name, ok, date: asOf, count: null, reason };
    },
  );
  const reads = signals.flatMap(({ id }) => byId.get(id)?.checkedAt.getTime() ?? []);
  return {
    red: [...signals, ...scheduled].filter((row) => !row.ok).length,
    checkedAt: reads.length > 0 ? new Date(Math.min(...reads)) : null,
    signals,
    crons: scheduled,
  };
}

/**
 * Only the person the founder digest is mailed to, and only once that mailbox is proven theirs: an
 * unconfirmed account can hold any address somebody typed.
 */
export function isPlatformOwner(
  account: { email: string; emailVerified: boolean } | null,
  owner: string | null,
): boolean {
  if (!owner || !account?.emailVerified) return false;
  return toEmail(account.email) === toEmail(owner);
}
