import type { Metadata } from "next";
import Link from "next/link";
import { EntryDone, EntryShell } from "@/components/account/EntryShell";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FieldGrid } from "@/components/ui/form";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { requestPasswordReset } from "./actions";

export const metadata: Metadata = {
  title: "Reset your password — DiveDay",
  robots: { index: false, follow: false },
};

// `instant = true`: this route has a real static shell. See ADR 20260804-instant-navigation.
export const instant = true;

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ sent?: string }>;
}) {
  const { sent } = await searchParams;
  const t = diverTranslator(await requestLocale());

  return (
    <div className="flex flex-1 flex-col">
      {sent ? (
        // The send is the whole outcome — the page has nothing left to ask,
        // so it reads as a terminal state rather than a form with a banner.
        <EntryDone
          wordmark
          homeLink
          glyph="sent"
          title={t("account.forgotPassword.sentTitle")}
          text={t("account.forgotPassword.sent")}
          action={
            <Link href="/sign-in" className="font-medium text-primary hover:underline">
              {t("account.common.backToSignIn")}
            </Link>
          }
        />
      ) : (
        <EntryShell
          wordmark
          homeLink
          title={t("account.forgotPassword.title")}
          description={t("account.forgotPassword.description")}
          footer={
            <p>
              <Link href="/sign-in" className="font-medium text-primary hover:underline">
                {t("account.common.backToSignIn")}
              </Link>
            </p>
          }
        >
          <form action={requestPasswordReset} className="flex flex-col gap-4">
            <FieldGrid columns={1} className="gap-y-4">
              <Field label={t("account.common.email")}>
                <input
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                  className={controlClass}
                />
              </Field>
            </FieldGrid>
            <SubmitButton pendingLabel={t("words.busy.sending")} className={buttonClass()}>
              {t("account.forgotPassword.submit")}
            </SubmitButton>
          </form>
        </EntryShell>
      )}
    </div>
  );
}
