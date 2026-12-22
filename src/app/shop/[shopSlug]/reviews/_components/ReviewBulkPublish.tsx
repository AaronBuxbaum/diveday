"use client";

import { createContext, useActionState, useContext, useRef } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { FormStatus } from "@/components/ui/form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { type BulkPublishResult, publishReviewsAction } from "../actions";

/** **Clear the whole worklist in one act** (ADR 20260827-people-not-lists, decision 3). */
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

/** What the last pass did. */
export function PublishAllStatus({ className }: { className: string }) {
  const t = useStaffTranslations();
  const { result, occurrence } = usePublishAll();
  if (!result) return <FormStatus className={className} />;
  if (result.ok) {
    return (
      <FormStatus tone="success" className={className} occurrenceKey={occurrence}>
        {t("reviews.notice.publishedMany", { count: result.published })}
      </FormStatus>
    );
  }
  return (
    <FormStatus tone="danger" className={className}>
      {t("reviews.notice.error")}
    </FormStatus>
  );
}
