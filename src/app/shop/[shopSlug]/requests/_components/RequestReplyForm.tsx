import { PriceField } from "@/components/PriceField";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { SummaryCaret } from "@/components/ui/disclosure";
import type { ForgivingCopy } from "@/components/ui/ForgivingInput";
import { Field, textareaClassFor } from "@/components/ui/form";
import { INTEREST_REPLY_MAX } from "@/lib/bookings/interest-reply-limit";

export type RequestReplyCopy = {
  open: string;
  label: string;
  /** Where it goes, already worded: "Goes to priya@example.com by email." */
  destination: string;
  send: string;
  sending: string;
};

/**
 * The whole-boat price a reply to a private charter carries,
 * in the shop's major unit; the writer words it into the diver's language.
 */
export type RequestQuoteField = {
  label: string;
  hint: string;
  currency: string;
  locale: string;
  copy: ForgivingCopy;
};

/**
 * **Answer a request from DiveDay**: a closed line under the lead that opens to one box and Send.
 */
export function RequestReplyForm({
  requestId,
  action,
  copy,
  quote,
  error,
}: {
  requestId: string;
  /** Posts `requestId` and `body` (`replyToRequestAction`). */
  action: (formData: FormData) => void;
  copy: RequestReplyCopy;
  /** Present only on a charter request: a price box above the words. */
  quote: RequestQuoteField | undefined;
  /** Why the last reply on this row did not go, when it is this row the notice names. */
  error: string | undefined;
}) {
  const fieldId = `reply-${requestId}`;
  return (
    <details className="group/reply mt-2" open={error ? true : undefined}>
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-primary [&::-webkit-details-marker]:hidden">
        <SummaryCaret className="group-open/reply:rotate-90" />
        {copy.open}
      </summary>
      <form action={action} className="mt-1 flex flex-col gap-2">
        <input type="hidden" name="requestId" value={requestId} />
        {quote ? (
          <PriceField
            id={`${fieldId}-quote`}
            name="quote"
            label={quote.label}
            hint={quote.hint}
            cents={null}
            currency={quote.currency}
            locale={quote.locale}
            copy={quote.copy}
          />
        ) : null}
        <Field label={copy.label} htmlFor={fieldId} description={copy.destination} error={error}>
          <textarea
            id={fieldId}
            name="body"
            required
            maxLength={INTEREST_REPLY_MAX}
            rows={3}
            className={textareaClassFor(3)}
          />
        </Field>
        <div>
          <SubmitButton
            pendingLabel={copy.sending}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {copy.send}
          </SubmitButton>
        </div>
      </form>
    </details>
  );
}
