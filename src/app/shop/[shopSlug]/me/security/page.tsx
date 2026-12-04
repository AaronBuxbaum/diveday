import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { FlashParams } from "@/components/FlashParams";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { StaffNoticeBanner } from "@/components/StaffNoticeBanner";
import { SubmitButton } from "@/components/SubmitButton";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { controlClass, Field } from "@/components/ui/form";
import type { NoticeTone } from "@/components/ui/tone";
import { getAccountSecurityPage } from "@/db/accounts/account-security";
import {
  isCurrentAccountSession,
  sessionDeviceLabel,
  sessionUserAgentDetails,
} from "@/features/accounts/account-session-device";
import {
  isStepUpPurpose,
  type StepUpPurpose,
  safeStepUpReturnPath,
} from "@/features/accounts/security-step-up";
import { requireShopSurface } from "@/features/accounts/session";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { openSecret, secretKeyFromEnvironment } from "@/lib/platform/secret-box";
import { STAFF_DESTINATION_LABEL_KEYS, staffDestination } from "@/lib/platform/staff-destinations";
import { noticeFromParam, shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";
import { formatDateTimeTz, formatRelativeDay } from "@/lib/time/format";
import { staffPageClass } from "../../_components/staff-page";
import { AccountSessionsList } from "./_components/AccountSessionsList";
import { FactorManagementSection } from "./_components/FactorManagementSection";
import { PasskeySection } from "./_components/PasskeySection";
import { PublicProfileSection } from "./_components/PublicProfileSection";
import { StepUpSection } from "./_components/StepUpSection";
import {
  beginTotpEnrollmentAction,
  disableTotpAction,
  enableTotpAction,
  refreshRecoveryCodesAction,
  revokeAllSessionsAction,
  revokeSessionAction,
} from "./actions";

// This page reads live account security state, but the segment's
// loading boundary still provides the static shell while those reads resolve.
export const instant = true;

/**
 * Static, like every other page under `/shop/**` (issue 1569).
 *
 * This was the tree's one staff `generateMetadata`, and it resolved the shop
 * **by the URL slug** to negotiate a locale for the title — a read of a tenant
 * row before anyone had shown the reader owns it. The body below is gated
 * properly by `requireShopSurface`, so nothing of that shop rendered; what
 * leaked was its configured language, in a `<title>`, to anyone who could
 * guess a slug. Small, and not a reason to keep the only exception in the
 * subtree.
 *
 * The English title is what the other forty-six staff pages do — route
 * metadata is a browser tab and a bookmark, not a surface, so the locale it
 * cost a tenant read to negotiate was never worth the negotiation.
 */
export const metadata: Metadata = { title: "Account settings — DiveDay" };

export default async function SecurityPage({
  params,
  searchParams,
}: {
  params: Promise<{ shopSlug: string }>;
  searchParams: Promise<{ notice?: string; purpose?: string; returnTo?: string }>;
}) {
  const { shopSlug } = await params;
  const query = await searchParams;
  const { db, shop, session } = await requireShopSurface(shopSlug);
  const account = await getAccountSecurityPage(
    db,
    session.user.personId,
    shop.id,
    session.user.sessionId,
  );
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const purpose: StepUpPurpose | null = isStepUpPurpose(query.purpose) ? query.purpose : null;
  const returnTo = safeStepUpReturnPath(shopSlug, query.returnTo);
  if (!account) return null;
  const { accountId, security, sessions, secret, passkeys, factorManagementVerified } = account;
  const recoveryCodes = await (async () => {
    const value = (await cookies()).get("diveday_totp_recovery_codes")?.value;
    const key = secretKeyFromEnvironment();
    if (!value || key.status !== "ok") return [] as string[];
    const opened = openSecret(value, key.key);
    if (!opened) return [] as string[];
    try {
      const parsed: unknown = JSON.parse(opened);
      if (!parsed || typeof parsed !== "object") return [] as string[];
      const record = parsed as { accountId?: unknown; codes?: unknown };
      if (record.accountId !== accountId || !Array.isArray(record.codes)) return [] as string[];
      return record.codes.filter(
        (code): code is string => typeof code === "string" && /^[A-Z2-7]{10}$/.test(code),
      );
    } catch {
      return [] as string[];
    }
  })();
  const notice = noticeFromParam<{ tone: NoticeTone; text: string }>(query.notice, {
    "staff-profile-saved": { tone: "success", text: t("staffing.publicProfile.saved") },
    "staff-profile-withdrawn": { tone: "success", text: t("staffing.publicProfile.withdrawn") },
    "crew-consent-saved": { tone: "success", text: t("staffing.notice.crewConsentSaved") },
    "crew-consent-withdrawn": { tone: "success", text: t("staffing.notice.crewConsentWithdrawn") },
    "staff-not-found": { tone: "danger", text: t("staffing.notice.staffNotFound") },
    invalid: { tone: "danger", text: t("staffing.notice.invalid") },
    "security-proof-required": {
      tone: "warning",
      text: t("settings.security.factorManagement.description"),
    },
    "security-proof-verified": {
      tone: "success",
      text: t("settings.security.factorManagement.verified"),
    },
    "security-proof-invalid": {
      tone: "danger",
      text: t("settings.security.factorManagement.invalid"),
    },
    "enrollment-started": {
      tone: "success",
      text: t("settings.security.notice.enrollmentStarted"),
    },
    "two-factor-enabled": { tone: "success", text: t("settings.security.notice.enabled") },
    "two-factor-disabled": { tone: "success", text: t("settings.security.notice.disabled") },
    "session-revoked": { tone: "success", text: t("settings.security.notice.sessionRevoked") },
    "code-invalid": { tone: "danger", text: t("settings.security.notice.codeInvalid") },
    "too-many-attempts": { tone: "danger", text: t("settings.security.notice.tooManyAttempts") },
    "security-unavailable": { tone: "danger", text: t("settings.security.notice.unavailable") },
    "security-invalid": { tone: "danger", text: t("settings.security.notice.invalid") },
    "step-up-required": {
      tone: "warning",
      text: t("settings.security.notice.stepUpRequired"),
    },
  });
  const isEnabled = Boolean(security?.totpEnabledAt);
  const now = nowDate();
  const sessionRows = sessions.map((item) => {
    const device = sessionDeviceLabel(item.userAgent);
    const deviceLabel =
      device.browser || device.os
        ? [
            device.browser ? t(`settings.security.browser.${device.browser}`) : null,
            device.os ? t(`settings.security.os.${device.os}`) : null,
          ]
            .filter(Boolean)
            .join(" · ")
        : t("settings.security.unknownDevice");
    return {
      id: item.id,
      deviceLabel,
      isCurrent: isCurrentAccountSession(session.user.sessionId, item.id),
      lastSeenAt: item.updatedAt,
      lastSeen: t("settings.security.lastSeen", {
        date: formatDateTimeTz(item.updatedAt, locale, shop.timezone),
      }),
      userAgent: sessionUserAgentDetails(item.userAgent),
      ipAddress: item.ipAddress,
    };
  });
  const recoveryCodesPanel =
    recoveryCodes.length > 0 ? (
      <div className="mt-5 rounded-lg border border-border bg-surface-sunken p-4 text-sm">
        <p className="font-medium">{t("settings.security.recoveryHeading")}</p>
        <p className="mt-1 text-muted">{t("settings.security.recoveryDescription")}</p>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {recoveryCodes.map((code) => (
            <code key={code} className="rounded bg-background px-2 py-1 text-center font-mono">
              {code}
            </code>
          ))}
        </div>
        <p className="mt-3 text-muted">{t("settings.security.recoveryWarning")}</p>
      </div>
    ) : null;
  return (
    <main className={staffPageClass("reading")}>
      <FlashParams params={["notice"]} />
      <ShopPageHeader
        title={t("settings.security.title")}
        // **The account's other two pages** (visual review 2026-10-24, A42):
        // the identity menu's one "Account settings" row lands here, so the
        // reader's calendar feed and email are a tap away from it.
        meta={
          <nav aria-label={t("settings.security.title")} className="flex flex-wrap gap-x-4">
            {(["calendarFeed", "emailSettings"] as const).map((id) => (
              <Link
                key={id}
                href={`${shopPath(shopSlug)}${staffDestination(id).suffix}`}
                className={buttonClass({ variant: "link", size: "sm", flush: true })}
              >
                {t(STAFF_DESTINATION_LABEL_KEYS[id])}
              </Link>
            ))}
          </nav>
        }
      />
      {notice ? <StaffNoticeBanner tone={notice.tone}>{notice.text}</StaffNoticeBanner> : null}
      {/* Section rhythm belongs to the page, not to each section: one
          `space-y-10` here, and no `mt-*` on any card
          (docs/design/forms-and-controls.md). The cards stood 24px apart,
          and the step-up card and the notice hung `mt-6` of their own (K-521). */}
      <div className="space-y-10">
        {!purpose && account.person ? (
          <PublicProfileSection shopSlug={shopSlug} person={account.person} t={t} />
        ) : null}
        <StepUpSection
          shopSlug={shopSlug}
          purpose={purpose}
          returnTo={returnTo}
          isEnabled={isEnabled}
          hasPasskeys={passkeys.length > 0}
          t={t}
        />
        {!purpose ? (
          <FactorManagementSection
            shopSlug={shopSlug}
            verified={factorManagementVerified}
            hasPasskeys={passkeys.length > 0}
            hasTotp={isEnabled}
            t={t}
          />
        ) : null}
        <PasskeySection
          locked={(isEnabled || passkeys.length > 0) && !factorManagementVerified}
          shopSlug={shopSlug}
          passkeys={passkeys}
          locale={locale}
          timeZone={shop.timezone}
          t={t}
        />
        <SectionCard
          title={t("settings.security.twoFactorHeading")}
          description={t("settings.security.twoFactorDescription")}
        >
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone={isEnabled ? "success" : "warning"}>
              {isEnabled ? t("settings.security.enabled") : t("settings.security.notEnabled")}
            </Badge>
            {!isEnabled ? (
              <details open={Boolean(secret)} className="basis-full sm:basis-auto">
                <summary
                  className={buttonClass({
                    variant: "secondary",
                    className: "cursor-pointer list-none [&::-webkit-details-marker]:hidden",
                  })}
                >
                  {t("settings.security.setupDisclosure")}
                </summary>
                {!secret ? (
                  <form action={beginTotpEnrollmentAction.bind(null, shopSlug)} className="mt-3">
                    <SubmitButton
                      pendingLabel={t("settings.security.starting")}
                      className={buttonClass({ variant: "secondary" })}
                    >
                      {t("settings.security.start")}
                    </SubmitButton>
                  </form>
                ) : (
                  <div className="mt-3 rounded-lg bg-surface-sunken p-4 text-sm">
                    <p>{t("settings.security.secretLabel")}</p>
                    <code className="mt-1 block break-all font-mono">{secret}</code>
                    <form
                      action={enableTotpAction.bind(null, shopSlug)}
                      className="mt-4 flex flex-wrap items-end gap-3"
                    >
                      <Field label={t("settings.security.codeLabel")}>
                        <input
                          name="code"
                          inputMode="numeric"
                          pattern="[0-9]{6}"
                          maxLength={6}
                          required
                          className={controlClass}
                        />
                      </Field>
                      <SubmitButton
                        pendingLabel={t("settings.security.enabling")}
                        className={buttonClass()}
                      >
                        {t("settings.security.enable")}
                      </SubmitButton>
                    </form>
                    {recoveryCodesPanel}
                  </div>
                )}
              </details>
            ) : (
              <form
                action={disableTotpAction.bind(null, shopSlug)}
                className="flex basis-full flex-wrap items-end gap-3"
              >
                <Field label={t("settings.security.verifiedCodeLabel")}>
                  <input
                    name="code"
                    autoComplete="one-time-code"
                    pattern="[0-9A-Za-z-]{6,32}"
                    maxLength={32}
                    required
                    className={controlClass}
                  />
                </Field>
                <SubmitButton
                  formAction={refreshRecoveryCodesAction.bind(null, shopSlug)}
                  pendingLabel={t("settings.security.refreshingRecoveryCodes")}
                  className={buttonClass()}
                >
                  {t("settings.security.refreshRecoveryCodes")}
                </SubmitButton>
                <SubmitButton
                  pendingLabel={t("settings.security.disabling")}
                  className={buttonClass({ variant: "secondary" })}
                >
                  {t("settings.security.disable")}
                </SubmitButton>
              </form>
            )}
          </div>
          {isEnabled ? recoveryCodesPanel : null}
        </SectionCard>
        <SectionCard
          title={t("settings.security.sessionsHeading")}
          description={t("settings.security.sessionsDescription")}
        >
          <AccountSessionsList
            rows={sessionRows}
            shopSlug={shopSlug}
            revokeAction={revokeSessionAction}
            labels={{
              thisDevice: t("settings.security.sessions.thisDevice"),
              includesThisDevice: t("settings.security.sessions.includesThisDevice"),
              browserLine: (browser) => t("settings.security.browserLine", { browser }),
              networkLine: (network) => t("settings.security.networkLine", { network }),
              unknownDevice: t("settings.security.unknownDevice"),
              unknownIp: t("settings.security.unknownIp"),
              revoke: t("settings.security.revoke"),
              revoking: t("settings.security.revoking"),
              group: (count, lastSeenAt) =>
                t("settings.security.sessions.group", {
                  count,
                  when: formatRelativeDay(lastSeenAt, now, locale, shop.timezone),
                }),
              showSessions: t("settings.security.sessions.showSessions"),
              showAll: t("settings.security.sessions.showAll"),
            }}
          />
          {/* Once, under the list, secondary. It signs out every session,
              this one included, and its words say so. */}
          <form action={revokeAllSessionsAction.bind(null, shopSlug)} className="mt-4">
            <SubmitButton
              pendingLabel={t("settings.security.revokingAll")}
              className={buttonClass({ variant: "secondary" })}
            >
              {t("settings.security.revokeAll")}
            </SubmitButton>
          </form>
        </SectionCard>
      </div>
    </main>
  );
}
