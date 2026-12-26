import { cn } from "cn";
import type { ComponentProps, ReactNode } from "react";

import { Icon, type IconName } from "./Icon";
import { Tip, type TipText } from "./Tip";

/** Joins tool buttons into one block, in a row or a column. */
export function ToolGroup({ vertical, children }: { vertical?: boolean; children: ReactNode }) {
  return (
    <div
      className={cn(
        "flex overflow-hidden rounded-control bg-well",
        vertical && "flex-col divide-y divide-surface",
      )}
    >
      {children}
    </div>
  );
}

type Props = Omit<ComponentProps<"button">, "name"> &
  TipText & {
    icon: IconName;
    /** Shows only the icon. The name still appears on hover. */
    compact?: boolean;
    /** For things that are switched on and off. */
    isOn?: boolean;
  };

/** A button for a tool. When it can't be used it goes grey, but it can still be focused and explain itself. */
export function ToolButton({
  icon,
  name,
  shortcut,
  help,
  whyNot,
  compact,
  isOn,
  onClick,
  ...props
}: Props) {
  return (
    <Tip {...{ name, shortcut, help, whyNot }} side={compact ? "bottom" : "right"}>
      <button
        type="button"
        aria-label={name}
        aria-pressed={isOn}
        className={cn(
          "flex items-center text-text hover:bg-raised aria-disabled:text-unavailable aria-pressed:bg-accent aria-pressed:text-on-accent",
          compact
            ? "size-control justify-center text-muted hover:text-text"
            : "h-tool w-full gap-2.5 px-2.5 text-left",
        )}
        {...props}
        onClick={(event) => {
          // After a mouse click the view gets the keyboard back, so shortcuts keep working.
          if (event.detail > 0) event.currentTarget.blur();
          onClick?.(event);
        }}
      >
        <span className={cn("contents", whyNot && "[&_svg]:opacity-45")}>
          <Icon name={icon} />
        </span>
        {!compact && <span className="leading-tight">{name}</span>}
      </button>
    </Tip>
  );
}
