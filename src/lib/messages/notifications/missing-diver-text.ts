import { staffTranslator } from "@/i18n/staff-messages";
import { log } from "@/lib/platform/log";
import type { ShopTexts } from "./courtesy";
import { smsRecipient } from "./sms";

/** The missing-diver alarm as an owner's text: H-20261220-text-owners-missing-diver */
export function missingDiverText(
  locale: string,
  input: { shopName: string; title: string; url: string },
): string {
  return staffTranslator(locale)("manifest.missingDiverAlert.text", input);
}

export function missingDiverAllClearText(
  locale: string,
  input: { shopName: string; title: string; stillMissing: number },
): string {
  const t = staffTranslator(locale);
  const words = { shopName: input.shopName, title: input.title };
  return input.stillMissing > 0
    ? t("manifest.missingDiverAlert.allClearTextStillMissing", {
        ...words,
        count: input.stillMissing,
      })
    : t("manifest.missingDiverAlert.allClearText", words);
}

const unsent = (error: unknown): "failed" => {
  const name = error instanceof Error ? error.name : "unknown";
  log("incident.missing_diver_text_threw", "warn", { error: name });
  return "failed";
};

type TextableOwner = { personId: string; locale: string | null; phone: string | null };

/** Each owner is claimed before the send and never tried twice: H-20261220-text-owners-missing-diver */
export async function textOwnersOnce(input: {
  owners: readonly TextableOwner[];
  sms: ShopTexts;
  claim: (personId: string) => Promise<boolean>;
  body: (locale: string | null) => string;
  stop?: () => Promise<boolean>;
}): Promise<{ sent: number; failed: number }> {
  const textOwner = async (owner: TextableOwner): Promise<"sent" | "failed" | "skipped"> => {
    const to = input.sms.configured === false ? null : smsRecipient(owner.phone);
    if (!to || (await input.sms.isStopListed(to))) return "skipped";
    if (!(await input.claim(owner.personId))) return "skipped";
    const delivery = await input.sms.send({ to, body: input.body(owner.locale) });
    return delivery.status === "sent" ? "sent" : "failed";
  };
  const count = { sent: 0, failed: 0, skipped: 0 };
  for (const owner of input.owners) {
    if (await input.stop?.().catch(() => false)) break;
    count[await textOwner(owner).catch(unsent)] += 1;
  }
  return { sent: count.sent, failed: count.failed };
}
