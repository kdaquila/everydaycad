import type { ReactNode } from "react";

/** Says that a list is empty, and what will fill it. */
export function EmptyState({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="px-3 py-2">
      <p>{title}</p>
      <p className="mt-0.5 text-small text-muted">{children}</p>
    </div>
  );
}
