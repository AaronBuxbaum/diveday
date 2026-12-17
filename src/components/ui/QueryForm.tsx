"use client";

import { usePathname, useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useTransition } from "react";

/**
 * A filter form whose URL carries its state: native GET before hydration, router navigation with
 * `scroll: false` after, dropping empty fields and keeping `keep` params.
 */
export function QueryForm({
  children,
  className = "",
  replace = true,
  keep,
  ref,
  ...rest
}: {
  children: ReactNode;
  className?: string;
  replace?: boolean;
  keep?: Record<string, string | undefined>;
  ref?: React.Ref<HTMLFormElement>;
} & Omit<React.FormHTMLAttributes<HTMLFormElement>, "method" | "onSubmit" | "className">) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(keep ?? {})) {
      if (value) params.set(key, value);
    }
    for (const [key, value] of new FormData(event.currentTarget).entries()) {
      if (typeof value !== "string") continue;
      // An empty box means no filter, so it leaves the URL.
      if (value === "") params.delete(key);
      else params.set(key, value);
    }
    const query = params.toString();
    startTransition(() => {
      const href = query ? `${pathname}?${query}` : pathname;
      if (replace) router.replace(href, { scroll: false });
      else router.push(href, { scroll: false });
    });
  }

  return (
    <form
      ref={ref}
      method="get"
      onSubmit={handleSubmit}
      aria-busy={pending}
      // The form dims while the server re-renders, so a tap is acknowledged without layout moving.
      className={`transition-opacity aria-busy:opacity-60 ${className}`}
      {...rest}
    >
      {children}
    </form>
  );
}
