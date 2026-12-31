import type { ReactNode } from "react";

import { Icon, type IconName } from "@/pieces/Icon";
import { Tip, type TipText } from "@/pieces/Tip";

/** A line in the panel of the selection. When it can't be used it goes grey and says why. */
export function PanelAction({
  icon,
  name,
  shortcut,
  help,
  whyNot,
  isOn,
  onClick,
}: TipText & { icon: IconName; isOn?: boolean; onClick: () => void }) {
  return (
    <Tip {...{ name, shortcut, help, whyNot }} side="right">
      <button
        type="button"
        aria-label={name}
        aria-pressed={isOn}
        aria-keyshortcuts={shortcut?.replace("Del", "Delete")}
        className="group/action flex h-control w-full shrink-0 items-center gap-1.5 rounded-control px-1.5 text-left hover:bg-raised aria-disabled:text-unavailable aria-pressed:bg-accent aria-pressed:text-on-accent"
        onClick={() => !whyNot && onClick()}
      >
        <span className="contents group-aria-disabled/action:[&_svg]:opacity-45">
          <Icon name={icon} />
        </span>
        <span className="truncate">{name}</span>
        <span className="ml-auto text-small tracking-tight whitespace-nowrap text-muted group-aria-pressed/action:text-current">
          {shortcut}
        </span>
      </button>
    </Tip>
  );
}

/** Some lines that belong together, with a thin line above all but the first. */
export const PanelGroup = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-col gap-0.5 border-border not-first:mt-2 not-first:border-t not-first:pt-2">
    {children}
  </div>
);
