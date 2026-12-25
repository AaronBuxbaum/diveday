import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { webPushPublicKey } from "@/lib/messages/notifications";
import {
  isPushSubscribedAction,
  isPushUsedElsewhereAction,
  subscribePushAction,
  unsubscribePushAction,
} from "../push-device-actions";
import { PushOptIn } from "./PushOptIn";

const PHONE_ALERT_WORDS = [
  "trips.offlineManifestManager.pushHeading",
  "trips.offlineManifestManager.pushBody",
  "trips.offlineManifestManager.pushEnable",
  "trips.offlineManifestManager.pushEnabling",
  "trips.offlineManifestManager.pushDisable",
  "trips.offlineManifestManager.pushOn",
  "trips.offlineManifestManager.pushUnsupported",
  "trips.offlineManifestManager.pushHomeScreenHint",
  "trips.offlineManifestManager.pushDenied",
  "trips.offlineManifestManager.pushError",
] as const;

/** The "Alerts on this phone" switch, the same on Me and on a manifest. */
export function PhoneAlerts({ locale, timeZone }: { locale: string; timeZone: string }) {
  return (
    <StaffIntlProvider locale={locale} timeZone={timeZone} namespaces={PHONE_ALERT_WORDS}>
      <PushOptIn
        publicKey={webPushPublicKey()}
        subscribeAction={subscribePushAction}
        unsubscribeAction={unsubscribePushAction}
        isSubscribedAction={isPushSubscribedAction}
        isUsedElsewhereAction={isPushUsedElsewhereAction}
      />
    </StaffIntlProvider>
  );
}
