import Link from "next/link";
import { notFound } from "next/navigation";
import { PaperSheet, SheetMark } from "@/components/paper/PaperSheet";
import { buttonClass } from "@/components/ui/button";
import { requireShopSurface } from "@/features/accounts/session";
import { getPassBooking } from "@/features/boarding/print-pass";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { publicAppUrl, recipientLocale } from "@/lib/messages/notifications";
import {
  PAPER_PASS_PAPER,
  PAPER_PASS_RECEIPT_PAPER,
  paperPassPath,
  passCodePayload,
  storefrontAddress,
} from "@/lib/platform/print-sheets";
import { shopPath } from "@/lib/platform/staff-notices";
import { packsLogbook } from "@/lib/sites/diver-planning";
import { nowDate } from "@/lib/time/clock";
import { formatDateWithYear, formatTime } from "@/lib/time/format";
import { meetingPointOfRows } from "@/lib/trips/meeting-point";
import { SheetCode } from "../../../print/_components/SheetCode";
import { SheetDocument } from "../../../print/_components/SheetDocument";
import { sheetAttribution } from "../../../print/_components/ShopSheet";

/**
 * **The paper pass** (A6, printed at the counter from one booking, `?pass=<bookingId>` on its departure) — ADR
 * 20260908-one-hand, decision 6, lever X.
 *
 * The pass (lever M) for a diver without a phone: where to be (the meeting
 * point, its address, landmark and parking), when, on which hull, what to bring, and a code the counter can read off paper exactly as it
 * reads one off glass.
 *
 * **The code carries the booking's id and nothing else** (`passCodePayload`).
 * Not a URL, not a name, not the shop: a booking id is not a capability — the
 * counter resolves it inside the session's own shop — so a pass left on a boat
 * seat hands a finder nothing, and the code can never become a second, quieter
 * spelling of a waiver link.
 *
 * **On a receipt roll too** (`&receipt=1`): the same words and the same code,
 * stacked in the 48 mm that 58 mm and 80 mm thermal printers both hold. The
 * counter reaches it from the pass's own screen, so nothing new sits in the
 * arrivals rows.
 *
 * **And nothing about the diver but their name.** No readiness, no waiver
 * state, no medical answer, no money. This is a document that leaves the
 * building in a stranger's pocket.
 */
export async function PaperPassSheet({
  shopSlug,
  tripId,
  bookingId,
  receipt,
}: {
  shopSlug: string;
  tripId: string;
  bookingId: string;
  /** The pass drawn for a receipt roll rather than an A6 card. */
  receipt: boolean;
}) {
  const paper = receipt ? PAPER_PASS_RECEIPT_PAPER : PAPER_PASS_PAPER;
  const { db, shop, session } = await requireShopSurface(shopSlug);
  const booking = await getPassBooking(db, shop.id, bookingId);
  // A booking of another departure names nothing here, like one of another shop.
  if (!booking || booking.tripId !== tripId) notFound();

  // **Two languages on one page** (fifth-loop ideas, item 49): the paper is
  // the diver's, so it speaks the language they read, or the shop's when they
  // never said; the screen around it (back, print) is the staffer's.
  const readerLocale = await requestLocale(shop.defaultLocale);
  const readerT = staffTranslator(readerLocale);
  const locale = recipientLocale(booking.diverLocale, shop.defaultLocale);
  const t = staffTranslator(locale);
  // The shop's own dock call, which is when a diver should *be there* — not
  // when a counter opens. The same figure the confirmation email states.
  const dockCallAt = new Date(booking.startsAt.getTime() - shop.dockCallMinutes * 60_000);
  // Where to go, as the trip page and the confirmation say it (ux review
  // 2026-10-11, item 27): the departure's meeting point, or the shop itself,
  // with the landmark and the parking note a diver without a phone needs most.
  const where = meetingPointOfRows(shop, booking);
  // The shop's list, then the logbook when it suggests one (`packsLogbook`;
  // the pass reads no cards, so a course pass leaves it off).
  const bring = packsLogbook({
    shopSuggests: shop.packingLogbook,
    courseSession: booking.courseSession,
    holdsCertification: false,
  })
    ? [...shop.packingList, t("print.sheet.pass.logbook")]
    : shop.packingList;

  return (
    <SheetDocument
      backHref={shopPath(shopSlug, "trips", tripId)}
      paper={paper}
      doors={
        <Link
          href={paperPassPath(shopSlug, tripId, booking.bookingId, { receipt: !receipt })}
          className={buttonClass({ variant: "ghost", size: "sm" })}
        >
          {readerT(receipt ? "print.counter.passCard" : "print.counter.passReceipt")}
        </Link>
      }
      brandDisplayFont={shop.brandDisplayFont}
      backLabel={readerT("trips.clock.guests")}
      printLabel={readerT("print.sheet.door")}
    >
      <PaperSheet
        paper={paper}
        lang={locale === readerLocale ? undefined : locale}
        band={
          <>
            <SheetMark name={shop.name} size="sm" />
            <span className="font-brand-display text-xs font-bold">{shop.name}</span>
          </>
        }
        foldLeft={sheetAttribution(
          t,
          formatDateWithYear(nowDate(), locale, shop.timezone),
          session.user.name,
        )}
        foldRight={storefrontAddress(shopSlug, publicAppUrl())}
      >
        <p className="paper-sheet-muted text-[0.625rem] font-bold tracking-[0.12em] uppercase">
          {t("print.sheet.pass.eyebrow")}
        </p>
        <h1 className="font-brand-display mt-1 text-xl leading-tight font-extrabold">
          {booking.tripTitle}
        </h1>
        <p className="font-brand-display text-xl leading-tight font-extrabold">
          {formatDateWithYear(booking.startsAt, locale, shop.timezone)} ·{" "}
          {formatTime(booking.startsAt, locale, shop.timezone)}
        </p>
        <p className="mt-3 text-sm font-semibold">{booking.diverName}</p>
        {booking.boatName ? <p className="paper-sheet-muted text-xs">{booking.boatName}</p> : null}
        <p className="paper-sheet-muted text-xs">
          {t("print.sheet.pass.beAtDock", {
            time: formatTime(dockCallAt, locale, shop.timezone),
          })}
        </p>
        <div className="mt-2 text-xs leading-snug">
          <p className="paper-sheet-muted text-[0.625rem] font-bold tracking-[0.12em] uppercase">
            {t("print.sheet.pass.whereHeading")}
          </p>
          <p className="font-semibold">{where.label}</p>
          {where.address ? <p>{where.address}</p> : null}
          {where.landmark ? (
            <p className="paper-sheet-muted">
              {t("print.sheet.pass.landmark", { landmark: where.landmark })}
            </p>
          ) : null}
          {where.parking ? (
            <p className="paper-sheet-muted">
              {t("print.sheet.pass.parking", { parking: where.parking })}
            </p>
          ) : null}
        </div>
        {bring.length > 0 ? (
          <p className="paper-sheet-muted mt-2 text-xs">
            {t("print.sheet.pass.bringHeading")}: {bring.join(", ")}
          </p>
        ) : null}
        {/* `gap-4`, 3.4mm at the print root: the code's quiet zone, four of
            its 0.8mm modules, overhangs its box (`SheetCode`) and must stay
            clear of the words beside it. */}
        <div
          className={
            receipt ? "mt-3 flex flex-col items-center gap-4" : "mt-4 flex items-center gap-4"
          }
        >
          <SheetCode
            value={passCodePayload(booking.bookingId)}
            label={t("print.sheet.pass.eyebrow")}
            size={24}
            className="shrink-0"
          />
          <span
            className={`paper-sheet-muted text-xs leading-snug ${receipt ? "text-center" : ""}`}
          >
            {t("print.sheet.pass.show")} {t("print.sheet.pass.code")}
          </span>
        </div>
      </PaperSheet>
    </SheetDocument>
  );
}
