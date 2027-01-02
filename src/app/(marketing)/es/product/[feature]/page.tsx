import { SPANISH } from "@/i18n/address-locale";
import {
  FeaturePage,
  featureMetadata,
  featureParams,
} from "../../../product/[feature]/FeaturePage";

// Waits for its address, so the built HTML has no placeholder (ADR 20270102-marketing-pages-built-per-language).
export const instant = false;

export const generateStaticParams = featureParams;

type Props = { params: Promise<{ feature: string }> };

export const generateMetadata = ({ params }: Props) => featureMetadata({ locale: SPANISH, params });

export default function SpanishFeaturePage({ params }: Props) {
  return <FeaturePage locale={SPANISH} params={params} />;
}
