import { PushOptIn } from "@/components/PushOptIn";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { webPushPublicKey } from "@/lib/messages/notifications";
import {
  isPushSubscribedAction,
  isPushUsedElsewhereAction,
  subscribePushAction,
  unsubscribePushAction,
} from "../push-device-actions";
import { pushOptInCopy } from "./push-opt-in-copy";

/** The "Alerts on this phone" switch, the same on Me and on a manifest. */
export function PhoneAlerts({ t }: { t: StaffTranslator }) {
  return (
    <PushOptIn
      publicKey={webPushPublicKey()}
      subscribeAction={subscribePushAction}
      unsubscribeAction={unsubscribePushAction}
      isSubscribedAction={isPushSubscribedAction}
      isUsedElsewhereAction={isPushUsedElsewhereAction}
      copy={pushOptInCopy(t)}
    />
  );
}
