import type { ReactNode } from "react";
import { CaretDown } from "@phosphor-icons/react";

export function SelectShell({ children }: { children: ReactNode }) {
  return (
    <div className="relative">
      {children}
      <CaretDown
        weight="bold"
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-ink"
      />
    </div>
  );
}
