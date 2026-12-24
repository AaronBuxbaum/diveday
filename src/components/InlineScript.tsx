/**
 * A `<script>` written into the page. `source` is text this codebase generates, never anything a
 * person typed; the lint configuration allows raw markup in this file only.
 */
export function InlineScript({ source, type }: { source: string; type?: "application/ld+json" }) {
  return (
    <script type={type} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: source }} />
  );
}
