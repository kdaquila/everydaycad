import { cn } from "cn";
import type { MouseEventHandler, ReactNode } from "react";

import { Icon, type IconName } from "./Icon";

/** One thing in a list. Its actions, such as a menu, sit at the end. */
export function ListRow({
  icon,
  name,
  isHeading,
  isInside,
  isSelected,
  isRelated,
  problems = [],
  onClick,
  onDoubleClick,
  actions,
}: {
  icon: IconName;
  name: string;
  /** For the first row of a group. */
  isHeading?: boolean;
  /** For the rows under it. */
  isInside?: boolean;
  isSelected?: boolean;
  /** Has to do with what is selected, such as the step that made a face. */
  isRelated?: boolean;
  /** What is wrong with it. */
  problems?: string[];
  onClick: MouseEventHandler;
  onDoubleClick?: MouseEventHandler;
  actions?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex rounded-control hover:bg-raised",
        isRelated && "bg-raised",
        isSelected && "bg-selected-row hover:bg-selected-row",
      )}
    >
      <button
        type="button"
        aria-current={isSelected}
        className={cn(
          "min-w-0 flex-1 rounded-control px-2 text-left",
          isInside && "pl-6",
          isHeading && "font-semibold",
        )}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
      >
        <span className="flex h-control items-center gap-2.5">
          <Icon name={icon} />
          <span className="truncate">{name}</span>
        </span>
        {problems.map((problem) => (
          <span key={problem} className="block pb-1.5 pl-7.5 text-small text-error-text">
            {problem}
          </span>
        ))}
      </button>
      {actions}
    </div>
  );
}
