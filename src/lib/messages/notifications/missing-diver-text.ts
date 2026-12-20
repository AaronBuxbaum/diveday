import { staffTranslator } from "@/i18n/staff-messages";
import type { PlainTextProvider } from "./courtesy";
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

type TextableOwner = { personId: string; locale: string | null; phone: string | null };

/** Each owner is claimed before the send and never tried twice: H-20261220-text-owners-missing-diver */
export async function textOwnersOnce(input: {
  owners: readonly TextableOwner[];
  sms: PlainTextProvider;
  claim: (personId: string) => Promise<boolean>;
  body: (locale: string | null) => string;
  stop?: () => Promise<boolean>;
}): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  for (const owner of input.owners) {
    if (await input.stop?.()) break;
    const to = input.sms.configured === false ? null : smsRecipient(owner.phone);
    if (!to || (await input.sms.isStopListed?.(to))) continue;
    if (!(await input.claim(owner.personId))) continue;
    const delivery = await input.sms.send({ to, body: input.body(owner.locale) });
    if (delivery.status === "sent") sent += 1;
    else failed += 1;
  }
  return { sent, failed };
}
