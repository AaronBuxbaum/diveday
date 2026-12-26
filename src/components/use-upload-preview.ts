"use client";

import { useEffect, useState } from "react";

export function useUploadPreview(pending: boolean) {
  const [preview, setPreview] = useState<string | null>(null);

  // The object URL lives exactly as long as the upload it previews: once the
  // form settles the saved photo has its own cell, so this one lets go.
  useEffect(() => {
    if (pending || !preview) return;
    URL.revokeObjectURL(preview);
    setPreview(null);
  }, [pending, preview]);

  return { preview, showPreview: (file: File) => setPreview(URL.createObjectURL(file)) };
}
