"use client";

import { useRouter } from "next/navigation";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { LiveRefresh } from "@/components/LiveRefresh";
import { ErrorToast } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { Dialog } from "@/components/ui/layer";
import { fill } from "@/i18n/fill";

type QrResult = { ok: true; qr: string } | { ok: false; guardianCheck?: true };
type ShowOptions = { guardianPresent?: boolean };
type Copy = {
  // copy-type-ok: there when the rule was set
  show: string;
  // copy-type-ok: there when the rule was set
  showFor: string;
  // copy-type-ok: there when the rule was set
  title: string;
  // copy-type-ok: there when the rule was set
  scan: string;
  // copy-type-ok: there when the rule was set
  close: string;
  // copy-type-ok: there when the rule was set
  loading: string;
  // copy-type-ok: there when the rule was set
  failed: string;
  /** A minor's code waits on the desk saying a guardian is here to co-sign. */
  // copy-type-ok: there when the rule was set
  guardianCheck?: string;
  // copy-type-ok: there when the rule was set
  guardianConfirm?: string;
};
type Selection = { bookingId: string; name: string };
const QrContext = createContext<null | {
  show: (selection: Selection) => void;
  label: string;
  labelFor: string;
}>(null);

/** One dialog owns the credential, so switching or closing destroys the previous image. */
export function CourseFormsQrProvider<Seat extends object>({
  children,
  action,
  seat,
  copy,
}: {
  children: ReactNode;
  /** Asked with the page's own `seat` (its departure, its party) and the student shown. */
  action: (shown: Seat & { bookingId: string; guardianPresent?: boolean }) => Promise<QrResult>;
  seat: Seat;
  copy: Copy;
}) {
  const [selected, setSelected] = useState<Selection | null>(null);
  // What the desk already confirmed for the person shown, kept for a fresh code.
  const confirmed = useRef<ShowOptions>({});
  const [result, setResult] = useState<QrResult | null>(null);
  const [monitoring, setMonitoring] = useState(false);
  const generation = useRef(0);
  // effect-ok: over the limit when the rule was set
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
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
    <QrContext.Provider value={{ show, label: copy.show, labelFor: copy.showFor }}>
      {children}
      {monitoring ? <LiveRefresh holdAfterTapMs={5000} /> : null}
      {selected ? (
        <CourseFormsQrDialog
          selected={selected}
          result={result}
          copy={copy}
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
  copy,
  onClose,
  onGuardianConfirmed,
}: {
  selected: Selection;
  result: QrResult | null;
  copy: Copy;
  onClose: () => void;
  onGuardianConfirmed: () => void;
}) {
  const router = useRouter();
  const close = () => {
    onClose();
    router.refresh();
  };
  return (
    <Dialog open onClose={close} title={copy.title}>
      <p className="font-semibold">{selected.name}</p>
      <p className="mt-2">{copy.scan}</p>
      {result === null ? (
        <p role="status" className="mt-4">
          {copy.loading}
        </p>
      ) : result.ok ? (
        // biome-ignore lint/performance/noImgElement: local data URL, never a remote image.
        <img
          src={result.qr}
          alt={copy.title}
          width={256}
          height={256}
          className="mt-4 size-64 max-w-full"
        />
      ) : result.guardianCheck && copy.guardianCheck && copy.guardianConfirm ? (
        // A minor's code waits on the desk's word that a guardian is here.
        <div className="mt-4">
          <p role="status">{copy.guardianCheck}</p>
          <button
            type="button"
            onClick={onGuardianConfirmed}
            className={buttonClass({ variant: "secondary", className: "mt-3" })}
          >
            {copy.guardianConfirm}
          </button>
        </div>
      ) : (
        <ErrorToast message={copy.failed} />
      )}
      <button
        type="button"
        onClick={close}
        className={buttonClass({ variant: "secondary", className: "mt-4" })}
      >
        {copy.close}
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
  if (!context) return null;
  return (
    <button
      type="button"
      aria-label={fill(context.labelFor, { name })}
      onClick={() => context.show({ bookingId, name })}
      className={buttonClass({ variant: quiet ? "ghost" : "secondary" })}
    >
      {context.label}
    </button>
  );
}
