export type ShareSheet = { share?: Navigator["share"] };

export function documentFonts(): FontFaceSet | undefined {
  const page: { fonts?: FontFaceSet } = document;
  return page.fonts;
}
