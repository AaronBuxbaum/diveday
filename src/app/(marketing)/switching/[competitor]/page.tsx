import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { guideMetadata, guideParams, MigrationGuidePage } from "./MigrationGuidePage";

// Waits for its address, so the built HTML has no placeholder (ADR 20270102-marketing-pages-built-per-language).
export const instant = false;

export const generateStaticParams = guideParams;

type Props = { params: Promise<{ competitor: string }> };

export const generateMetadata = ({ params }: Props) =>
  guideMetadata({ locale: DEFAULT_DIVER_LOCALE, params });

export default function EnglishMigrationGuidePage({ params }: Props) {
  return <MigrationGuidePage locale={DEFAULT_DIVER_LOCALE} params={params} />;
}
