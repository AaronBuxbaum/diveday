import { SubmitButton } from "@/components/SubmitButton";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import type { StaffTranslator } from "@/i18n/staff-messages";
import {
  groupDeviceTag,
  groupSessions,
  SESSION_GROUPS_SHOWN,
  type SessionGroup,
} from "./group-sessions";

export type AccountSessionDisplayRow = {
  id: string;
  deviceLabel: string;
  isCurrent: boolean;
  /** When the session was last seen, for grouping and ordering. */
  lastSeenAt: Date;
  /** The same instant, worded: "last seen Oct 23, 10:04 AM EDT". */
  lastSeen: string;
  userAgent: string | null;
  ipAddress: string | null;
};

type RevokeAction = (formData: FormData) => void | Promise<void>;

const SUMMARY_CLASS =
  "flex min-h-11 w-fit cursor-pointer list-none items-center gap-1 py-2 text-sm font-medium text-primary focus-visible:focus-ring-inset [&::-webkit-details-marker]:hidden";

/**
 * Every active session, one row per device: "Chrome · Linux", how many sessions and when one was
 * last seen, and each session's own Revoke inside the row's "Show sessions".
 */
export function AccountSessionsList({
  rows,
  t,
  formatWhen,
  revokeAction,
}: {
  rows: readonly AccountSessionDisplayRow[];
  t: StaffTranslator;
  formatWhen: (lastSeenAt: Date) => string;
  revokeAction: RevokeAction;
}) {
  const groups = groupSessions(rows);
  const shown = groups.slice(0, SESSION_GROUPS_SHOWN);
  const rest = groups.slice(SESSION_GROUPS_SHOWN);
  const list = (items: SessionGroup<AccountSessionDisplayRow>[]) => (
    <ul className="divide-y divide-border">
      {items.map((group) => (
        <SessionGroupRow
          key={group.deviceLabel}
          group={group}
          t={t}
          formatWhen={formatWhen}
          revokeAction={revokeAction}
        />
      ))}
    </ul>
  );
  return (
    <div className="border-y border-border">
      {list(shown)}
      {rest.length > 0 ? (
        <details className="group/all border-t border-border">
          <summary className={SUMMARY_CLASS}>
            {t("settings.security.sessions.showAll")}
            <DisclosureCaret className="group-open/all:rotate-90" />
          </summary>
          {list(rest)}
        </details>
      ) : null}
    </div>
  );
}

function SessionGroupRow({
  group,
  t,
  formatWhen,
  revokeAction,
}: {
  group: SessionGroup<AccountSessionDisplayRow>;
  t: StaffTranslator;
  formatWhen: (lastSeenAt: Date) => string;
  revokeAction: RevokeAction;
}) {
  const tag = groupDeviceTag(group);
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium">{group.deviceLabel}</span>
        {tag ? <Badge tone="success">{t(`settings.security.sessions.${tag}`)}</Badge> : null}
      </div>
      <p className="text-sm text-muted">
        {t("settings.security.sessions.group", {
          count: group.sessions.length,
          when: formatWhen(group.lastSeenAt),
        })}
      </p>
      <details className="group/sessions">
        <summary className={SUMMARY_CLASS}>
          {t("settings.security.sessions.showSessions")}
          <DisclosureCaret className="group-open/sessions:rotate-90" />
        </summary>
        <ul className="space-y-3 pb-2">
          {group.sessions.map((row) => (
            <li
              key={row.id}
              className="flex flex-col gap-2 border-s-2 border-border ps-3 sm:flex-row sm:items-start"
            >
              <div className="min-w-0 flex-1 space-y-1 text-sm">
                <p className="flex flex-wrap items-center gap-2">
                  <span>{row.lastSeen}</span>
                  {row.isCurrent ? (
                    <Badge tone="success" size="sm">
                      {t("settings.security.sessions.thisDevice")}
                    </Badge>
                  ) : null}
                </p>
                <div className="space-y-1 break-all text-muted">
                  <p>
                    {t("settings.security.browserLine", {
                      browser: row.userAgent ?? t("settings.security.unknownDevice"),
                    })}
                  </p>
                  <p>
                    {t("settings.security.networkLine", {
                      network: row.ipAddress ?? t("settings.security.unknownIp"),
                    })}
                  </p>
                </div>
              </div>
              <form action={revokeAction} className="shrink-0">
                <input type="hidden" name="sessionId" value={row.id} />
                <SubmitButton
                  pendingLabel={t("settings.security.revoking")}
                  className={buttonClass({ variant: "ghost", size: "sm", flush: true })}
                >
                  {t("settings.security.revoke")}
                </SubmitButton>
              </form>
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}
