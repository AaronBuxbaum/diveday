import type { Key, ReactNode } from "react";
import { ErrorToast, Toast } from "@/components/Toast";
import { StatusMarkColumn } from "@/components/ui/StatusMark";
import type { NoticeTone } from "@/components/ui/tone";
import { type ToneName, toneMark } from "@/components/ui/tone";

/** A tone added to `NoticeTone` but not `ToneName` is a compile error here. */
type NoticeBannerTone = Extract<ToneName, NoticeTone>;

export function ShopNotice({
  children,
  tone = "success",
  role = "status",
  className = "",
  occurrenceKey,
  persistent = false,
}: {
  children: ReactNode;
  tone?: NoticeBannerTone;
  role?: "status" | "alert";
  className?: string;
  occurrenceKey?: Key;
  persistent?: boolean;
}) {
  if (tone === "success" && !persistent)
    return <Toast message={children} pausable occurrenceKey={occurrenceKey} />;
  // An error is a toast; a `danger` standing queue says `persistent`.
  if (tone === "danger" && !persistent)
    return <ErrorToast message={children} occurrenceKey={occurrenceKey} />;
  // `-strong` success ink clears AA on its tint.
  const toneClass =
    tone === "danger"
      ? "border-danger/20 bg-danger-tint text-danger"
      : tone === "warning"
        ? "border-warning/25 bg-warning/10 text-foreground"
        : tone === "neutral"
          ? "border-border bg-surface-sunken text-foreground"
          : "border-success/20 bg-success-tint text-success-strong";
  const mark = toneMark(tone);

  return (
    <div
      role={role}
      // `rise-in` with reduced-motion stilling it. First-baseline row: the mark's column carries one
      // line of the notice's text (`StatusMarkColumn`), so it meets the words' first line.
      className={`rise-in flex items-baseline gap-2 rounded-inset border px-4 py-3 text-sm font-medium ${toneClass} ${className}`}
    >
      {mark ? <StatusMarkColumn variant={mark} /> : null}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
