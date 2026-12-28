import { cn } from "cn";
import type { ComponentProps, ReactNode } from "react";

import { Icon, type IconName } from "./Icon";
import { Tip, type TipText } from "./Tip";

/** Joins tool buttons into one block, in a row or a column. */
export function ToolGroup({
  label,
  vertical,
  isOverView,
  children,
}: {
  label?: string;
  vertical?: boolean;
  /** For a block over the 3D view, so that the pins of notes stay clear of it. */
  isOverView?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role={label && "group"}
      aria-label={label}
      data-over-view={isOverView}
      className={cn(
        "flex overflow-hidden rounded-control bg-well",
        vertical && "flex-col divide-y divide-surface",
      )}
    >
      {children}
    </div>
  );
}

/** How a row of a vertical `ToolGroup` is laid out. */
export const toolRow = "flex h-tool w-full items-center gap-2.5 px-2.5 text-left";

type Props = Omit<ComponentProps<"button">, "name"> &
  TipText & {
    icon: IconName;
    /** Shows only the icon. The name still appears on hover. */
    compact?: boolean;
    /** For things that are switched on and off. */
    isOn?: boolean;
  };

/** A button for a tool. When it can't be used it goes grey, but it can still be focused and explain itself. */
export function ToolButton({ icon, name, shortcut, help, whyNot, compact, isOn, ...props }: Props) {
  return (
    <Tip {...{ name, shortcut, help, whyNot }} side={compact ? "bottom" : "right"}>
      <button
        type="button"
        aria-label={name}
        aria-pressed={isOn}
        className={cn(
          "text-text hover:bg-raised aria-disabled:text-unavailable aria-pressed:bg-accent aria-pressed:text-on-accent",
          compact
            ? "flex size-control items-center justify-center text-muted hover:text-text"
            : toolRow,
        )}
        {...props}
      >
        <span className={cn("contents", whyNot && "[&_svg]:opacity-45")}>
          <Icon name={icon} />
        </span>
        {!compact && <span className="leading-tight">{name}</span>}
      </button>
    </Tip>
  );
}
