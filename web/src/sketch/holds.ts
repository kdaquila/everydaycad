import { cn } from "cn";

/* Constraints and dimensions both hold something in place, so their icons and labels look the same. */

export type Look = "plain" | "hovered" | "selected" | "wrong";

const BACKGROUNDS: Record<Look, string> = {
  plain: "bg-hold",
  hovered: "bg-hold-hovered",
  selected: "bg-hold-selected",
  wrong: "bg-hold-wrong",
};

/** The look of an icon or label. `isLit` is for one that is under the mouse, selected or the like. */
export const holdLook = (look: Look, isLit: boolean) =>
  cn(
    "border",
    BACKGROUNDS[look],
    isLit ? "border-text" : "border-hold-edge",
    (isLit || look === "wrong") && "z-10",
  );
