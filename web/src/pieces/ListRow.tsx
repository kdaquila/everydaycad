import { cn } from "cn";
import type { MouseEventHandler, ReactNode } from "react";

import { Button } from "@/components/ui/button";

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
  fix,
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
  /** What can be done about that. */
  fix?: { name: string; run: () => void };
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
      <div className="min-w-0 flex-1">
        <button
          type="button"
          aria-current={isSelected}
          className={cn(
            "w-full rounded-control px-2 text-left",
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
        {fix && (
          <Button
            variant="link"
            className={cn("mb-1 ml-7", isInside && "ml-11")}
            aria-label={`${fix.name}: ${name}`}
            onClick={fix.run}
          >
            {fix.name}
          </Button>
        )}
      </div>
      {actions}
    </div>
  );
}
