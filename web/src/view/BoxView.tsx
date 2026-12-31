import { cn } from "cn";

import { useBox } from "./box";

/** The box that is being drawn. Its edge is dashed if it also takes what it only touches. */
export function BoxView() {
  const box = useBox((state) => state.box);
  if (!box) return null;
  const { left, top, right, bottom, takesTouched } = box;
  return (
    <div
      data-testid="box"
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute border border-focus bg-accent/15",
        takesTouched && "border-dashed",
      )}
      style={{ left, top, width: right - left, height: bottom - top }}
    />
  );
}
