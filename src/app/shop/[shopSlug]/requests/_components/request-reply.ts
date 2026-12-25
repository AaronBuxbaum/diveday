import { forgivingCopy } from "@/components/ui/forgiving-copy";
import type { DateInterestRow } from "@/db/bookings/interest-dates";
import { INTEREST_REPLY_DAILY_CAP, interestReplyRoute } from "@/features/bookings/interest-reply";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { displayStoredPhone } from "@/lib/people/forgiving-fields";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import { keysOf } from "@/lib/platform/typed-record";
import { type RequestReplyNotice, replyToRequestAction } from "../actions";
import type { RequestReply } from "./RequestLedgerRow";

/** What `?notice=` says about the last reply: its sentence, and whether that sits on the request's own row. */
export function requestReplyNotice(notice: string | undefined, t: StaffTranslator) {
  const outcome = noticeFromParam<{ tone: "success" | "danger"; row: boolean }>(notice, {
    "reply-sent": { tone: "success", row: false },
    "reply-closed": { tone: "danger", row: false },
    "reply-failed": { tone: "danger", row: true },
    "reply-refused": { tone: "danger", row: true },
    "reply-capped": { tone: "danger", row: true },
    "reply-bad-quote": { tone: "danger", row: true },
    "reply-quote-not-allowed": { tone: "danger", row: true },
    "reply-send-limit": { tone: "danger", row: true },
  } satisfies Record<RequestReplyNotice, { tone: "success" | "danger"; row: boolean }>);
  const words: Record<RequestReplyNotice, string> = {
    "reply-sent": t("requests.replyNotice.sent"),
    "reply-closed": t("requests.replyNotice.closed"),
    "reply-failed": t("requests.replyNotice.failed"),
    "reply-refused": t("requests.replyNotice.refused"),
    "reply-capped": t("requests.replyNotice.capped", { count: INTEREST_REPLY_DAILY_CAP }),
    "reply-bad-quote": t("requests.replyNotice.badQuote"),
    "reply-quote-not-allowed": t("requests.replyNotice.quoteNotAllowed"),
    "reply-send-limit": t("shared.limits.sendLimit", { thing: "replies" }),
  };
  const code = keysOf(words).find((known) => known === notice);
  return outcome && code ? { ...outcome, text: words[code] } : undefined;
}

/** The form, for a request a reply can reach (`interestReplyRoute`); the address it names is the request's own. */
export function requestReply(
  request: DateInterestRow,
  {
    shop,
    mayQuote,
    error,
    locale,
    t,
  }: {
    shop: { addressCountry: Parameters<typeof interestReplyRoute>[1]; currency: string };
    mayQuote: boolean;
    error: string | undefined;
    locale: string;
    t: StaffTranslator;
  },
): RequestReply | undefined {
  const route = interestReplyRoute(request, shop.addressCountry);
  if (!route) return undefined;
  return {
    action: replyToRequestAction,
    destination:
      route.channel === "email"
        ? t("requests.replyForm.toEmail", { to: route.to })
        : t("requests.replyForm.toText", { to: displayStoredPhone(route.to) }),
    // A private charter is answered with a price for the whole boat.
    quote:
      request.charter && mayQuote
        ? {
            label: t("requests.replyForm.quoteLabel"),
            hint: t("requests.replyForm.quoteHint"),
            currency: shop.currency,
            locale,
            copy: forgivingCopy(t),
          }
        : undefined,
    error,
  };
}
