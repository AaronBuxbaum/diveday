import type { ReactNode } from "react";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { Bone, Pending } from "@/components/ui/pending";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { OFFLINE_NOTICE_CLASS } from "./offline-notice";
import { StatusMessage } from "./StatusMessage";

// mutation-ok: how many placeholder rows the shape draws, nothing more
const PLACEHOLDER_ROWS = [0, 1, 2];

/**
 * The page's shape with no words, in `boat-mode` like the view: the segment's `loading.tsx`, the
 * shell's `<Suspense>` fallback, and the view until it knows the device's language.
 */
export function OfflineManifestSkeleton() {
  return (
    <main className="boat-mode mx-auto w-full max-w-3xl flex-1 px-6 py-16">
      <Pending>
        <Bone className="h-4 w-32" />
        <Bone className="mt-2 h-9 w-64 max-w-full" />
        <div className="mt-8">
          {PLACEHOLDER_ROWS.map((i) => (
            <div key={i} className="border-t border-border py-4 last:border-b">
              <Bone className="h-5 w-56 max-w-full" />
              <Bone className="mt-2 h-4 w-40 max-w-full" />
            </div>
          ))}
        </div>
      </Pending>
    </main>
  );
}

export function OfflineOpeningScreen({
  t,
  message,
}: {
  t: OfflineManifestTranslator;
  message: string;
}) {
  return (
    <main className="boat-mode mx-auto w-full max-w-3xl flex-1 px-6 py-16">
      <ShopPageHeader
        eyebrow={t("shared.offlineManifest.single.eyebrow")}
        title={t("shared.offlineManifest.openingHeading")}
        meta={
          <p className="text-muted" role="status" aria-live="polite">
            <StatusMessage message={message} />
          </p>
        }
      />
    </main>
  );
}

/** A server-detected shop switch: keep encrypted events, never leave the old roster actionable. */
export function OfflineTenantVerificationScreen({
  t,
  message,
}: {
  t: OfflineManifestTranslator;
  message: string;
}) {
  return (
    <main className="boat-mode mx-auto w-full max-w-3xl flex-1 px-6 py-16">
      <ShopPageHeader
        eyebrow={t("shared.offlineManifest.single.eyebrow")}
        title={t("shared.offlineManifest.single.tenantChangedHeading")}
        meta={
          <p className="text-muted" role="status" aria-live="polite">
            <StatusMessage message={message} />
          </p>
        }
      />
    </main>
  );
}

/** A `?trip=` with no saved copy: never saved, purged for another shop, or unreadable; the last two are named. */
export function OfflineNoSavedTrip({
  t,
  message,
  removedForOtherShop,
  readFailed,
  discardNotice,
  foreignPendingChanges = false,
}: {
  t: OfflineManifestTranslator;
  message: string;
  removedForOtherShop: boolean | null;
  readFailed: boolean;
  discardNotice: ReactNode;
  foreignPendingChanges?: boolean;
}) {
  // A purge for another shop and a failed read each get their own words: "nothing saved" would be false.
  const unreadable = readFailed && !removedForOtherShop;
  return (
    <main className="boat-mode mx-auto w-full max-w-3xl flex-1 px-6 py-16">
      {discardNotice}
      {foreignPendingChanges ? (
        <p
          className={`${OFFLINE_NOTICE_CLASS} mb-4 border-warning/40 bg-warning/10 text-pretty`}
          role="status"
          aria-live="polite"
        >
          {t("shared.offlineManifest.reconcile.foreignPending")}
        </p>
      ) : null}
      <ShopPageHeader
        eyebrow={t("shared.offlineManifest.single.eyebrow")}
        title={
          removedForOtherShop
            ? t("shared.offlineManifest.single.removedOtherShopHeading")
            : unreadable
              ? t("shared.offlineManifest.single.readFailedHeading")
              : t("shared.offlineManifest.single.emptyHeading")
        }
        meta={
          <p className="text-muted" role="status">
            {removedForOtherShop === null || unreadable ? (
              <StatusMessage message={message} />
            ) : removedForOtherShop ? (
              t("shared.offlineManifest.single.removedOtherShopMessage")
            ) : (
              t("shared.offlineManifest.reconcile.noneForTrip")
            )}
          </p>
        }
      />
      <div className="mt-6 rounded-panel border border-border bg-surface-sunken p-8 text-center sm:p-10">
        <div
          className="mx-auto grid size-12 place-items-center rounded-inset bg-surface text-2xl"
          aria-hidden="true"
        >
          <DiveDayIcon name="empty" className="size-5 text-primary" />
        </div>
        <p className="mx-auto mt-4 max-w-md text-muted">
          {removedForOtherShop
            ? t("shared.offlineManifest.single.removedOtherShopHint")
            : unreadable
              ? t("shared.offlineManifest.single.readFailedHint")
              : t("shared.offlineManifest.single.emptyHint")}
        </p>
      </div>
    </main>
  );
}
