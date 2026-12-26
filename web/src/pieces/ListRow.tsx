import { cn } from "cn";
import type { ReactNode } from "react";

import { Icon, type IconName } from "./Icon";

/** One thing in a list. Its actions, such as a menu, sit at the end. */
export function ListRow({
  icon,
  name,
  isSelected,
  onClick,
  actions,
}: {
  icon: IconName;
  name: string;
  isSelected?: boolean;
  onClick: () => void;
  actions?: ReactNode;
}) {
  return (
    <div className={cn("flex rounded-control hover:bg-raised", isSelected && "bg-selected-row")}>
      <button
        type="button"
        aria-current={isSelected}
        className="flex h-control min-w-0 flex-1 items-center gap-2.5 rounded-control px-2 text-left"
        onClick={onClick}
      >
        <Icon name={icon} />
        <span className="truncate">{name}</span>
      </button>
      {actions}
    </div>
  );
}
