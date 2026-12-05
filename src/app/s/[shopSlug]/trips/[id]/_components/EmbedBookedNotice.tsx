import Link from "next/link";
import { EarnedMoment } from "@/components/EarnedMoment";
import { buttonClass } from "@/components/ui/button";
import { StatusInView } from "@/components/ui/StatusInView";
import type { BookingMailState } from "@/db/messages/notification-deliveries";
import { diverTranslator } from "@/i18n/messages";
import { firstNameOf } from "@/lib/people/person-name";
import { embedCalendarPath } from "@/lib/public-site/embed-routes";
import { formatShortDate, formatTimeRangeTz } from "@/lib/time/format";
import type { Confirmed, Shop, Trip } from "./types";

/**
 * What a diver sees after booking **inside the embed widget**, and nowhere
 * else. Everywhere else a booking redirects straight to the diver's own
 * `/ready` page, which is the one page after booking (ADR
 * 20260820-one-page-after-booking).
 *
 * The embed is the one place that honestly needs a second surface. The frame
 * (`embed/trip/<id>`) is an iframe on a shop's own website (ADR 20260726-schedule-embed), and
 * `/ready/**` is deliberately outside the framing allowlist — so a redirect
 * there would hand the shop's visitor a frame the CSP blocks instead of a
 * confirmation. A server action cannot navigate the top-level window, so the
 * frame stays put and this says the two things that cannot wait: the seat is
 * taken, and here is the door out to everything else.
 *
 * Everything the old confirmation panel carried in here — the waiver step, the
 * payment forms, the rental fit, the party claim links — is one `target="_top"`
 * tap away on `/ready`, where it is not competing with a shop's own page for a
 * few hundred pixels of iframe. The waiver was already excluded from the embed
 * for the same framing reason, so it is the only one that loses nothing at all.
 */
export function EmbedBookedNotice({
  shop,
  shopSlug,
  locale,
  trip,
  confirmed,
  readinessLink,
  mailState,
  payNotice,
  paymentUrl = null,
}: {
  shop: Shop;
  shopSlug: string;
  /** The negotiated request locale, not the shop's stored default. */
  locale: string;
  trip: Trip;
  confirmed: Confirmed;
  /**
   * The page's `?pay=` value. `cancelled`: the diver backed out of the hosted
   * payment page and Stripe returned them here. `code-used-up`: the code they
   * typed had nothing left, so no payment page opened. The seat was committed
   * before checkout ever started either way, so the one thing worth saying is
   * that it survived — the balance itself is on `/ready`, where every other
   * payment state now lives. Anything else says nothing.
   */
  payNotice: string | undefined;
  /**
   * The booking's live browser readiness link (`/ready/<token>`), read and
   * never minted by the page (issue #2711), or null when that link is gone:
   * the diver then has the emailed one, and no button is drawn.
   */
  readinessLink: string | null;
  /**
   * What mail actually went for this booking — see
   * `bookingConfirmationMailState`. One email per booking (UX review
   * 2026-10-11, item 7): the confirmation, carrying the waiver as its first
   * step when one is owed. A walk-in party member with no address of their
   * own gets none, so the page must not promise it.
   */
  mailState: BookingMailState;
  /**
   * The hosted Stripe page for this booking, when paying was part of booking
   * and the diver is inside the embed — where that page cannot be framed, so
   * the frame says so and opens it at the top level (ADR
   * 20260901-diveday-reimagined, decision 2: the lightbox's payment "still
   * opens the real page, stated"). Null when nothing is owed, or after the
   * diver came back from Stripe.
   */
  paymentUrl?: string | null;
}) {
  const t = diverTranslator(locale);
  return (
    // One block of the page's `space-y-10`, with no margin of its own: the
    // page sets its distance from the section above (pixel-craft class 4,
    // K-162), and its own lines keep their rhythm inside it.
    <div>
      <div role="status" aria-live="polite" aria-atomic="true">
        <EarnedMoment
          title={t("booking.confirmedHeading", {
            name: firstNameOf(confirmed.person.fullName, t("ready.namelessFallback")),
          })}
        >
          <p className="mb-2 font-medium">{trip.title}</p>
          <p>
            {t("booking.confirmedDockCall", {
              date: formatShortDate(trip.startsAt, locale, shop.timezone),
              time: formatTimeRangeTz(trip.startsAt, trip.endsAt, locale, shop.timezone),
              minutes: shop.dockCallMinutes,
            })}
          </p>
        </EarnedMoment>
      </div>
      <StatusInView />

      {/* Where to look next. Claimed only when the mail actually left the
          building, and the waiver named only when the confirmation carried
          one, so a diver whose signature still covers this trip is never
          told a link is coming. */}
      {mailState === "confirmationWithWaiver" ? (
        <p className="mt-3 text-sm text-muted">{t("booking.confirmationWithWaiverOnTheWay")}</p>
      ) : mailState === "confirmation" ? (
        <p className="mt-3 text-sm text-muted">{t("booking.confirmationOnTheWay")}</p>
      ) : null}

      {payNotice === "cancelled" ? (
        <p className="mt-3 text-sm text-muted">{t("booking.paymentStillOpen")}</p>
      ) : payNotice === "code-used-up" ? (
        <p className="mt-3 text-sm text-muted">{t("booking.codeUsedUp")}</p>
      ) : null}

      {/* Paying is the one thing this frame cannot do itself. Said in words,
          and the door is the page's primary — above the readiness link, which
          is where the balance lives if the diver leaves this for later. */}
      {paymentUrl ? (
        <div className="mt-4">
          <p className="text-sm text-muted">{t("booking.embedPayNext")}</p>
          <a href={paymentUrl} target="_top" className={`${buttonClass()} mt-3`}>
            {t("booking.continueToPayment")}
          </a>
        </div>
      ) : null}

      {/* The two ways onward, in the order they matter: out to everything this
          seat still needs, then back into the widget itself.

          **One of them is the act.** Both used to render at link weight, a
          semibold blue line above a medium blue line, with the shop's own
          "Questions? phone · email" in blue beneath them — three same-coloured
          offers where there is one thing to do next (principle 8). The
          readiness page is a button; the way back into the widget is quiet
          text. It demotes again to `secondary` when there is a balance to pay,
          because that door is then the section's one primary and two solid
          buttons stacked would put the diver back where they started.

          `_top`, always, on the first: `/ready/[token]` isn't in the embed
          framing allowlist (ADR 20260726-schedule-embed), so a same-frame click
          would swap the working widget for a frame Content-Security-Policy
          silently blocks. The second stays inside the frame, on the framed
          calendar's path, so the schedule doesn't reload into full page chrome.

          A bare `<a>` rather than `next/link` for the first: it leaves the app
          either way, and a prefetch would carry the bearer link in a request
          nobody asked for.

          `gap-2`: the focus ring reaches 5px, and at `gap-1` a focused way
          back drew its top arm on the button's own green (pixel-craft class
          7, K-536). */}
      <div className="mt-4 flex flex-col items-start gap-2">
        {readinessLink ? (
          <a
            href={readinessLink}
            target="_top"
            className={buttonClass(paymentUrl ? { variant: "secondary" } : undefined)}
          >
            {t("booking.trackReadiness")}
          </a>
        ) : null}
        <Link
          href={embedCalendarPath(shopSlug)}
          className="inline-flex min-h-11 items-center text-sm text-muted hover:underline"
        >
          {t("common.backToSchedule")}
        </Link>
      </div>
    </div>
  );
}
