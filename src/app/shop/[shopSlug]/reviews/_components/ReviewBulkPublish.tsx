// i18n-exempt-file: every visible label arrives as an already-translated prop.
"use client";

import { createContext, useActionState, useContext, useRef } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { FormStatus } from "@/components/ui/form";
import { fill, pluralForm } from "@/i18n/fill";
import { type BulkPublishResult, publishReviewsAction } from "../actions";

/**
 * **Clear the whole worklist in one act** (ADR 20260827-people-not-lists, decision 3). Staff client
 * components take their words as props — they cannot translate (ADR
 * 20260730-staff-copy-localization).
 */
const PublishAllContext = createContext<{
  result: BulkPublishResult;
  occurrence: number;
  publish: (formData: FormData) => void;
} | null>(null);

export function PublishAllProvider({ children }: { children: React.ReactNode }) {
  const [result, publish] = useActionState(publishReviewsAction, null);
  const lastResult = useRef<BulkPublishResult>(null);
  const occurrence = useRef(0);
  if (result !== lastResult.current) {
    lastResult.current = result;
    occurrence.current += 1;
  }
  return (
    <PublishAllContext.Provider value={{ result, occurrence: occurrence.current, publish }}>
      {children}
    </PublishAllContext.Provider>
  );
}

function usePublishAll() {
  const context = useContext(PublishAllContext);
  if (!context) throw new Error("Review publish-all control used outside its provider");
  return context;
}

/** The group header's act. */
export function PublishAllButton({
  reviewIds,
  label,
  pendingLabel,
  className,
}: {
  /** Every waiting row on screen, in the order they render. */
  reviewIds: readonly string[];
  label: string;
  pendingLabel: string;
  className: string;
}) {
  const { publish } = usePublishAll();
  return (
    <form action={publish}>
      {reviewIds.map((reviewId) => (
        <input key={reviewId} type="hidden" name="reviewIds" value={reviewId} />
      ))}
      <SubmitButton pendingLabel={pendingLabel} className={className}>
        {label}
      </SubmitButton>
    </form>
  );
}

/** The words this control reports with, translated on the server ahead of it. */
export type BulkPublishCopy = {
  /** `{count}` templates, fetched with `t.raw` — the count is only known client-side. */
  publishedManyOne: string;
  publishedManyOther: string;
  error: string;
};

/** What the last pass did. */
export function PublishAllStatus({
  copy,
  className = "",
}: {
  copy: BulkPublishCopy;
  className?: string;
}) {
  const { result, occurrence } = usePublishAll();
  if (!result) return <FormStatus className={className} />;
  if (result.ok) {
    return (
      <FormStatus tone="success" className={className} occurrenceKey={occurrence}>
        {fill(
          pluralForm(result.published, {
            one: copy.publishedManyOne,
            other: copy.publishedManyOther,
          }),
          { count: result.published },
        )}
      </FormStatus>
    );
  }
  return (
    <FormStatus tone="danger" className={className}>
      {copy.error}
    </FormStatus>
  );
}
