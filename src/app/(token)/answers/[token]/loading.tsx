import { EntryShell } from "@/components/account/EntryShell";

export default function AnswersLoading() {
  return (
    <EntryShell
      pending
      wordmark
      description
      fields={["fullName", "cardAgency", "cardLevel", "cardNumber", "lastDiveMonth"]}
    />
  );
}
