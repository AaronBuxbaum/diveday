import { EntryShell } from "@/components/account/EntryShell";

/** Entry-shell-shaped skeleton for email verification (design principle 1). */
export default function VerifyLoading() {
  return <EntryShell pending wordmark description={false} panel={false} footnote={false} />;
}
