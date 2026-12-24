"use client";

import { useRouter } from "next/navigation";
import { createContext, type ReactNode, useContext, useRef, useState } from "react";
import { LiveRefresh } from "@/components/LiveRefresh";
import { ErrorToast } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { Dialog } from "@/components/ui/layer";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { QrSigning } from "./qr-signing";

type QrResult = { ok: true; qr: string } | { ok: false; guardianCheck?: true };
type ShowOptions = { guardianPresent?: boolean };

type Selection = { bookingId: string; name: string };
const QrContext = createContext<null | {
  show: (selection: Selection) => void;
  signing: QrSigning;
}>(null);

/** One dialog owns the credential, so switching or closing destroys the previous image. */
export function CourseFormsQrProvider<Seat extends object>({
  children,
  action,
  seat,
  signing,
}: {
  children: ReactNode;
  /** Asked with the page's own `seat` (its departure, its party) and the student shown. */
  action: (shown: Seat & { bookingId: string; guardianPresent?: boolean }) => Promise<QrResult>;
  seat: Seat;
  signing: QrSigning;
}) {
  const [selected, setSelected] = useState<Selection | null>(null);
  // What the desk already confirmed for the person shown, kept for a fresh code.
  const confirmed = useRef<ShowOptions>({});
  const [result, setResult] = useState<QrResult | null>(null);
  const [monitoring, setMonitoring] = useState(false);
  const generation = useRef(0);
  const close = () => {
    generation.current++;
    setResult(null);
    setSelected(null);
  };
  const show = (selection: Selection, options: ShowOptions = {}) => {
    const current = ++generation.current;
    if (selection.bookingId !== selected?.bookingId) confirmed.current = {};
    confirmed.current = { ...confirmed.current, ...options };
    setSelected(selection);
    setResult(null);
    void action({
      ...seat,
      bookingId: selection.bookingId,
      guardianPresent: confirmed.current.guardianPresent,
    })
      .then((next) => {
        if (generation.current === current) {
          setResult(next);
          if (next.ok) setMonitoring(true);
        }
      })
      .catch(() => {
        if (generation.current === current) setResult({ ok: false });
      });
  };
  return (
    <QrContext.Provider value={{ show, signing }}>
      {children}
      {monitoring ? <LiveRefresh holdAfterTapMs={5000} /> : null}
      {selected ? (
        <CourseFormsQrDialog
          selected={selected}
          result={result}
          signing={signing}
          onClose={close}
          onGuardianConfirmed={() => show(selected, { guardianPresent: true })}
        />
      ) : null}
    </QrContext.Provider>
  );
}

function CourseFormsQrDialog({
  selected,
  result,
  signing,
  onClose,
  onGuardianConfirmed,
}: {
  selected: Selection;
  result: QrResult | null;
  signing: QrSigning;
  onClose: () => void;
  onGuardianConfirmed: () => void;
}) {
  const router = useRouter();
  const t = useStaffTranslations();
  const close = () => {
    onClose();
    router.refresh();
  };
  return (
    <Dialog open onClose={close} title={t(signing.title)}>
      <p className="font-semibold">{selected.name}</p>
      <p className="mt-2">{t(signing.scan)}</p>
      {result === null ? (
        <p role="status" className="mt-4">
          {t(signing.loading)}
        </p>
      ) : result.ok ? (
        // biome-ignore lint/performance/noImgElement: local data URL, never a remote image.
        <img
          src={result.qr}
          alt={t(signing.title)}
          width={256}
          height={256}
          className="mt-4 size-64 max-w-full"
        />
      ) : result.guardianCheck && signing.guardian ? (
        // A minor's code waits on the desk's word that a guardian is here.
        <div className="mt-4">
          <p role="status">{t(signing.guardian.check)}</p>
          <button
            type="button"
            onClick={onGuardianConfirmed}
            className={buttonClass({ variant: "secondary", className: "mt-3" })}
          >
            {t(signing.guardian.confirm)}
          </button>
        </div>
      ) : (
        <ErrorToast message={t(signing.failed)} />
      )}
      <button
        type="button"
        onClick={close}
        className={buttonClass({ variant: "secondary", className: "mt-4" })}
      >
        {t(signing.close)}
      </button>
    </Dialog>
  );
}

export function CourseFormsQrButton({
  bookingId,
  name,
  quiet = false,
}: Selection & {
  /** A link already reached them: the code is the second way, drawn quieter. */
  quiet?: boolean;
}) {
  const context = useContext(QrContext);
  const t = useStaffTranslations();
  if (!context) return null;
  return (
    <button
      type="button"
      aria-label={t(context.signing.showFor, { name })}
      onClick={() => context.show({ bookingId, name })}
      className={buttonClass({ variant: quiet ? "ghost" : "secondary" })}
    >
      {t(context.signing.show)}
    </button>
  );
}
