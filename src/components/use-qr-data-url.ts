"use client";

import { useEffect, useState } from "react";

export function useQrDataUrl(text: string | null): string | null {
  const [drawn, setDrawn] = useState<string | null>(null);
  useEffect(() => {
    if (text === null) return;
    let cancelled = false;
    void import("qrcode").then(async (QRCode) => {
      const url = await QRCode.toDataURL(text, { margin: 1, width: 240 });
      if (!cancelled) setDrawn(url);
    });
    return () => {
      cancelled = true;
    };
  }, [text]);
  return drawn;
}
