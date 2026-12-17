import type { ReactNode } from "react";
import { ChromeBar } from "@/components/chrome/ChromeBar";
import { Wordmark } from "@/components/Logo";

/** The header of `/hello`, the page the cold email links to: the wordmark and nothing else. */
export default function LetterLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col">
      <ChromeBar wide leading={<Wordmark href="/" className="text-foreground" />} />
      {children}
    </div>
  );
}
