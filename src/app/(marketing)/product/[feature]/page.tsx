import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { FeaturePage, featureMetadata, featureParams } from "./FeaturePage";

// Waits for its address, so the built HTML has no placeholder (ADR 20270102-marketing-pages-built-per-language).
export const instant = false;

export const generateStaticParams = featureParams;

type Props = { params: Promise<{ feature: string }> };

export const generateMetadata = ({ params }: Props) =>
  featureMetadata({ locale: DEFAULT_DIVER_LOCALE, params });

export default function EnglishFeaturePage({ params }: Props) {
  return <FeaturePage locale={DEFAULT_DIVER_LOCALE} params={params} />;
}
