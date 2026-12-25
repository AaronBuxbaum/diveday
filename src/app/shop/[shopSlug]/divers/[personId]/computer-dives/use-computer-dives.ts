"use client";

import { useRouter } from "next/navigation";
import { type SubmitEvent, useReducer, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";
import type { ParsedComputerDive } from "@/lib/after-the-dive/computer-import";
import { useImportSource } from "./ComputerImportSetup";
import {
  changeAction,
  commitAction,
  exportAction,
  exportCsvAction,
  previewAction,
} from "./computer-actions";
import { importReviewReducer, readyToImport } from "./import-review";

export type HistoryDive = {
  id: string;
  record: ParsedComputerDive;
  annotation: string;
  deletedAt: Date | null;
};

export function useComputerDives(personId: string) {
  const router = useRouter();
  const source = useImportSource();
  const [review, changeReview] = useReducer(importReviewReducer, null);
  const [error, setError] = useState(0);
  const [saved, setSaved] = useState(0);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const run = (action: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    startTransition(async () => {
      try {
        await action();
      } catch {
        setError((value) => value + 1);
      } finally {
        busy.current = false;
      }
    });
  };
  const reset = () => {
    // The picker is disabled while a review is open, so it takes focus only once that is drawn.
    flushSync(() => {
      changeReview({ type: "closed" });
      source.resetSource();
    });
    if (fileInput.current) fileInput.current.value = "";
    fileInput.current?.focus();
  };
  const payload = () => {
    const data = new FormData();
    for (const file of source.files) data.append("files", file);
    data.set("importOptions", JSON.stringify(source.options));
    return data;
  };
  const onPreview = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!source.valid) return;
    run(async () => {
      const response = await previewAction(personId, payload());
      if (!response.ok) {
        setError((value) => value + 1);
        return;
      }
      changeReview({
        type: "opened",
        preview: response.value,
        requestKey: crypto.randomUUID(),
      });
    });
  };
  const ready = review !== null && readyToImport(review);
  const onCommit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!review || !ready) return;
    const { requestKey, selected, offsets } = review;
    run(async () => {
      const data = payload();
      data.set("requestKey", requestKey);
      data.set("confirmedPersonId", personId);
      const timeOffsets: Record<string, number | null> = {};
      for (const key of selected) {
        data.append("selected", key);
        timeOffsets[key] = offsets[key]?.trim() ? Number(offsets[key]) : null;
      }
      data.set("timeOffsets", JSON.stringify(timeOffsets));
      const response = await commitAction(personId, data);
      if (!response.ok) {
        setError((value) => value + 1);
        return;
      }
      changeReview({ type: "committed", result: response.value });
      router.refresh();
    });
  };
  const mutate = (dive: HistoryDive, intent: "note" | "delete" | "restore", note = "") =>
    run(async () => {
      const response = await changeAction({ personId, id: dive.id, intent, note });
      if (!response.ok) {
        setError((value) => value + 1);
        return;
      }
      setSaved((value) => value + 1);
      router.refresh();
    });
  const download = (format: "json" | "csv") =>
    run(async () => {
      const response = await (format === "csv" ? exportCsvAction : exportAction)(personId);
      if (!response.ok) {
        setError((value) => value + 1);
        return;
      }
      const url = URL.createObjectURL(
        new Blob([response.value], {
          type: format === "csv" ? "text/csv;charset=utf-8" : "application/json",
        }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `computer-dives.${format}`;
      link.click();
      URL.revokeObjectURL(url);
    });
  return {
    source,
    review,
    changeReview,
    error,
    saved,
    pending,
    fileInput,
    reset,
    onPreview,
    ready,
    onCommit,
    mutate,
    download,
  };
}
