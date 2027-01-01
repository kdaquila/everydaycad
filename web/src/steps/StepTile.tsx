import { cn } from "cn";
import { type ComponentProps, useId } from "react";

import { Button } from "@/components/ui/button";
import { Icon } from "@/pieces/Icon";
import { Described, type ListRow, useScrolledTo } from "@/pieces/ListRow";
import { Said } from "@/pieces/Said";

type Look = Omit<
  ComponentProps<typeof ListRow>,
  "tag" | "marks" | "isHeading" | "depth" | "hasFoldRoom" | "flagged"
>;

/** A step where they go from left to right. It is the same as a `ListRow`, but upright. */
export function StepTile({
  icon,
  name,
  description,
  detail,
  fold,
  isSelected,
  isRelated,
  isDoomed,
  isFaint,
  whyNot,
  isCurrent,
  isAt,
  problems = [],
  note,
  flags = 0,
  fix,
  onClick,
  onDoubleClick,
  onContextMenu,
  onPoint,
  actions,
}: Look) {
  const [descriptionId, messageId] = [useId(), useId()];
  const button = useScrolledTo(isAt);
  const isFlagged = problems.length > 0;
  const hasMessage = isFlagged || Boolean(note);
  return (
    <div
      data-whole=""
      data-related={isRelated || undefined}
      className={cn(
        "group/row relative flex shrink-0 scroll-mx-6 rounded-control hover:bg-raised",
        isRelated && "bg-raised",
        isSelected && "bg-selected-row hover:bg-selected-row",
        isDoomed && "bg-doomed-row hover:bg-doomed-row",
      )}
      onContextMenu={onContextMenu}
      onPointerEnter={onPoint && (() => onPoint(true))}
      onPointerLeave={onPoint && (() => onPoint(false))}
    >
      <Described id={descriptionId} name={name} description={description} side="top">
        <button
          ref={button}
          type="button"
          data-row=""
          tabIndex={isCurrent ? undefined : -1}
          aria-current={isSelected}
          aria-disabled={whyNot !== undefined || undefined}
          {...(hasMessage && {
            "aria-describedby": description?.trim() ? `${descriptionId} ${messageId}` : messageId,
          })}
          title={whyNot ?? (description?.trim() ? undefined : name)}
          className={cn(
            "flex max-w-36 min-w-24 flex-col items-center rounded-control px-2 pt-2 pb-1.5 text-center",
            isFaint && "opacity-50",
          )}
          onClick={onClick}
          onDoubleClick={onDoubleClick}
        >
          <span className="relative mb-1">
            <Icon name={icon} isLarge />
            {(isFlagged || flags > 0) && (
              <span
                aria-hidden="true"
                className="absolute -top-1 left-full flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-small leading-none font-bold text-on-tip"
              >
                {flags > 1 ? flags : "!"}
              </span>
            )}
          </span>
          <span className="max-w-full truncate">{name}</span>
          {detail && <span className="max-w-full truncate text-small text-muted">{detail}</span>}
        </button>
      </Described>
      {hasMessage && (
        <div className="flex w-72 flex-col py-1.5 pr-2 text-small">
          <div id={messageId} className="min-h-0 overflow-y-auto">
            {note && !isFlagged && <p className="text-muted">{note}</p>}
            {problems.map((problem) => (
              <p key={problem} className="text-error-text">
                <Said text={problem} />
              </p>
            ))}
          </div>
          {fix && (
            <Button
              variant="link"
              className="h-auto self-start px-0 pt-0.5"
              aria-label={`${fix.name}: ${name}`}
              onClick={fix.run}
            >
              {fix.name}
            </Button>
          )}
        </div>
      )}
      {fold && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`${fold.isFolded ? "Unfold" : "Fold"} ${name}`}
          aria-expanded={!fold.isFolded}
          className={cn(
            "absolute top-0 right-0 flex size-control items-center justify-center text-muted hover:text-text",
            fold.isFolded ? "-rotate-90" : "rotate-90",
          )}
          onClick={fold.onFold}
        >
          <Icon name="down" />
        </button>
      )}
      {/* In the corners beside the icon. What is between them still belongs to the step. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex *:pointer-events-auto">
        {actions}
      </div>
    </div>
  );
}
