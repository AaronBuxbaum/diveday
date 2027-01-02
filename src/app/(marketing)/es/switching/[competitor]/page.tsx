import { SPANISH } from "@/i18n/address-locale";
import {
  guideMetadata,
  guideParams,
  MigrationGuidePage,
} from "../../../switching/[competitor]/MigrationGuidePage";

// Waits for its address, so the built HTML has no placeholder (ADR 20270102-marketing-pages-built-per-language).
export const instant = false;

export const generateStaticParams = guideParams;

type Props = { params: Promise<{ competitor: string }> };

export const generateMetadata = ({ params }: Props) => guideMetadata({ locale: SPANISH, params });

export default function SpanishMigrationGuidePage({ params }: Props) {
  return <MigrationGuidePage locale={SPANISH} params={params} />;
}
