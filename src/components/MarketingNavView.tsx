import { ChromeBar } from "@/components/chrome/ChromeBar";
import { FunnelTag } from "@/components/FunnelTag";
import { Wordmark } from "@/components/Logo";
import { MarketingNavLinks } from "@/components/MarketingNavLinks";
import { ShopDoor } from "@/components/ShopDoor";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";

/**
 * The marketing header's markup, the same for every visitor: a signed-in staffer's own door is filled in by
 * the browser ({@link ShopDoor}). `demoAction` (`enterDemoAction`) is a prop because its module imports
 * `better-auth`, which a unit test of this markup cannot load.
 */
export function MarketingNavView({
  locale,
  pending = false,
  demoAction,
}: {
  locale: DiverLocale;
  /** Static navigation placeholder: the menu must wait for the resolved header. */
  pending?: boolean;
  demoAction: (formData: FormData) => void | Promise<void>;
}) {
  const t = diverTranslator(locale);
  const links = [
    { href: "/product", label: t("nav.product") },
    { href: "/pricing", label: t("nav.pricing") },
    { href: "/switching", label: t("nav.switch") },
    { href: "/about", label: t("nav.about") },
  ];

  return (
    <ChromeBar
      wide
      leading={<Wordmark href="/" className="text-foreground" />}
      trailing={
        <nav
          aria-label={t("nav.mainNavigation")}
          className="flex items-center gap-1.5 sm:gap-2 lg:gap-3"
        >
          <MarketingNavLinks
            links={links}
            signedOutLink={{ href: "/sign-in", label: t("nav.signIn") }}
            menuLabel={t("nav.menu")}
            pending={pending}
          />
          {/* One CTA slot, two audiences. Somebody already signed in cannot try
              the demo or start a trial — they have a shop — so the slot becomes
              the door back to it. Every marketing page carries it, the funnel's
              own pages included. */}
          <ShopDoor
            label={t("nav.goToShop")}
            className={buttonClass({ variant: "outline", className: "whitespace-nowrap" })}
          >
            {/* The demo leads everywhere in the funnel (docs/product/marketing.md,
                "The two doors, and which one leads"); the nav is a single door,
                not the pair `FunnelCtas` renders. Secondary weight: each marketing
                page carries its own primary CTA, and two competing primaries on
                first paint was a real "what do I click?" cost (design review). */}
            <form action={demoAction}>
              <FunnelTag source="nav" />
              <SubmitButton
                pendingLabel={t("nav.gettingReady")}
                className={buttonClass({
                  variant: "outline",
                  busy: true,
                  className: "whitespace-nowrap",
                })}
              >
                <span className="lg:hidden" aria-hidden="true">
                  {t("nav.tryDemoShort")}
                </span>
                <span className="hidden lg:inline" aria-hidden="true">
                  {t("nav.tryDemo")}
                </span>
                <span className="sr-only">{t("nav.tryDemo")}</span>
              </SubmitButton>
            </form>
          </ShopDoor>
        </nav>
      }
    />
  );
}
