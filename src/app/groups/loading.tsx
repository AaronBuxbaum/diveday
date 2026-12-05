import { EntryShell } from "@/components/account/EntryShell";
import { MarketingFooterFallback } from "@/components/MarketingFooter";

/** The start form's shape while the locale streams in. */
export default function GroupsLoading() {
  return (
    <div className="flex flex-1 flex-col">
      <EntryShell
        pending
        wordmark
        descriptionLines={{ base: 3, sm: 2 }}
        fields={["name", "leaderName", "leaderEmail", "tripDate", "timeZone", "place", "boatName"]}
      />
      <MarketingFooterFallback />
    </div>
  );
}
