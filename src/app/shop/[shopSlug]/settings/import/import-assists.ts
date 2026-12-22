import { canPerson } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { assistsAvailable } from "@/features/ai/assists";
import { mapImportColumnsAction } from "./assist-actions";
import type { ImportWizardAssist } from "./ImportWizard";

/**
 * **Claude's two doors on the Import page** (ADR 20261018-claude-assists): the column mapping in
 * the Divers wizard (`import`), and the Website tab (`setup`), which writes settings and so also
 * asks the settings gate.
 */
export async function importAssists(db: AppDb, shopId: string, personId: string) {
  const [assists, canSetUp] = await Promise.all([
    assistsAvailable(db, shopId),
    canPerson(db, shopId, personId, "manageShopSettings"),
  ]);
  const website = assists && canSetUp;
  const wizard: ImportWizardAssist | undefined = assists ? mapImportColumnsAction : undefined;
  return {
    website,
    wizard,
    /** The tab asked for, or Divers when it is the Website tab and that is not on offer. */
    tab: <T extends string>(asked: T): T | "divers" =>
      asked === "website" && !website ? "divers" : asked,
  };
}
