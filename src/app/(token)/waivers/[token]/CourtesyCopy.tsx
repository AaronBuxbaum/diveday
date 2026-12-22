export function CourtesyCopy({ id, children }: { id?: string; children: string }) {
  return (
    <p
      id={id}
      lang="es"
      data-courtesy-copy=""
      className="mt-2 border-s-2 border-border ps-3 text-base font-normal text-muted text-pretty"
    >
      {children}
    </p>
  );
}
