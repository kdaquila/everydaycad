import { cn } from "cn";
import {
  type MouseEventHandler,
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useRef,
} from "react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Said } from "@/pieces/Said";

import { Icon, type IconName } from "./Icon";

const INDENT = [0, 16, 36, 56]; // pixels
const DEEPER = 12; // for each one after that, so that there is still room for the names

const ROOMY = 230; // pixels. In a list that is narrower than this, the rows are indented less.

const FOLD_ROOM = 14; // pixels, for the button that folds a row

/**
 * How far the icon of a row is from the left with this many around it, and with some more on top.
 * `hasFoldRoom` is for a list in which any row can fold, so that all of its icons are in one column.
 */
export function indentOf(depth: number, hasFoldRoom = false, extra = 0) {
  const more = extra + (hasFoldRoom ? FOLD_ROOM : 0);
  const wide = INDENT[depth] ?? INDENT.at(-1)! + (depth - INDENT.length + 1) * DEEPER;
  return `calc(min(${wide}px, ${((wide / ROOMY) * 100).toFixed(1)}%) + ${more}px)`;
}

/** Shows what something is when you hover over it. Without a description there is no card at all. */
export function Described({
  id,
  name,
  description,
  side = "left",
  children,
}: {
  id: string;
  name: string;
  description?: string;
  side?: "left" | "top";
  children: ReactElement;
}) {
  if (!description?.trim()) return children;
  return (
    <Tooltip disableHoverablePopup>
      {/* Screen readers don't read the card, so it is also here for them. */}
      <span id={id} hidden>
        {description}
      </span>
      <TooltipTrigger render={children} aria-describedby={id} />
      <TooltipContent side={side}>
        <p className="font-semibold wrap-anywhere">{name}</p>
        <p className="mt-1.5 line-clamp-12 whitespace-pre-line wrap-anywhere">{description}</p>
      </TooltipContent>
    </Tooltip>
  );
}

/** Scrolls to a row once `isAt` says so. The keyboard goes along, but only if it was in the same list. */
export function useScrolledTo(isAt: boolean | undefined) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!isAt || !button.current) return;
    // With its message, if it has one.
    (button.current.closest("[data-whole]") ?? button.current).scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
    const before = document.activeElement?.closest("[data-row]");
    // The Outline and the Steps panel can both have a row for the same thing.
    const isSameList = before?.closest("[data-list]") === button.current.closest("[data-list]");
    if (before && isSameList) button.current.focus();
  }, [isAt]);
  return button;
}

/** One thing in a list. Its actions, such as a menu, sit at the end. */
export function ListRow({
  icon,
  name,
  description,
  detail,
  tag,
  marks,
  isHeading,
  depth = 0,
  fold,
  hasFoldRoom = fold !== undefined,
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
  flagged,
  fix,
  onClick,
  onDoubleClick,
  onContextMenu,
  onPoint,
  actions,
}: {
  icon: IconName;
  name: string;
  /** What it is, in the words of whoever made it. It only shows when you hover over the row. */
  description?: string;
  /** More about it, in small text under the name. */
  detail?: string;
  /** A short word in a box beside the name, and what it means. */
  tag?: { text: string; meaning: string };
  /** Small icons beside the name, for things that are good to know. */
  marks?: { icon: IconName; name: string }[];
  /** For the first row of a group. */
  isHeading?: boolean;
  /** How many rows this one is inside. */
  depth?: number;
  /** For a row that can hide the ones inside it. */
  fold?: { isFolded: boolean; onFold: () => void };
  /** Leaves room for that button, also without one. Every row of a list gets the same. */
  hasFoldRoom?: boolean;
  isSelected?: boolean;
  /** Has to do with what is selected, such as the step that made a face. */
  isRelated?: boolean;
  /** Is about to be deleted, or won't work without what is. */
  isDoomed?: boolean;
  /** Isn't in the 3D view now, such as a part that is hidden. */
  isFaint?: boolean;
  /** Why a click does nothing now. It shows when you hover over the row. */
  whyNot?: string;
  /**
   * For a list that the arrow keys move through. Only one of its rows has this, which is the one that
   * Tab goes to. Leave it out if every row can be reached with Tab.
   */
  isCurrent?: boolean;
  /** Whether the keyboard is there, or it was just picked. Then the list scrolls to it. */
  isAt?: boolean;
  /** What is wrong with it. */
  problems?: string[];
  /** Something that is good to know about it, in the same place as a problem but quiet. */
  note?: string;
  /** How many things are wrong that only show somewhere else, such as in the rows that are folded away. */
  flags?: number;
  /** Which ones those are. */
  flagged?: string;
  /** What can be done about that. */
  fix?: { name: string; run: () => void };
  onClick: MouseEventHandler;
  onDoubleClick?: MouseEventHandler;
  onContextMenu?: MouseEventHandler;
  /** Says when the mouse comes to the row, and when it leaves. */
  onPoint?: (isOn: boolean) => void;
  actions?: ReactNode;
}) {
  const descriptionId = useId();
  const button = useScrolledTo(isAt);
  const isFlagged = problems.length > 0;
  const hasMessage = isFlagged || Boolean(note);
  return (
    <div
      data-whole=""
      data-related={isRelated || undefined}
      className={cn(
        // The line with the problems can lie over the lowest rows.
        "group/row relative flex scroll-mb-10 rounded-control hover:bg-raised",
        (tag || depth > 0) && "@container/row",
        isRelated && "bg-raised",
        isSelected && "bg-selected-row hover:bg-selected-row",
        isDoomed && "bg-doomed-row hover:bg-doomed-row",
      )}
      style={{ paddingLeft: indentOf(depth, hasFoldRoom) }}
      onContextMenu={onContextMenu}
      onPointerEnter={onPoint && (() => onPoint(true))}
      onPointerLeave={onPoint && (() => onPoint(false))}
    >
      {fold && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`${fold.isFolded ? "Unfold" : "Fold"} ${name}`}
          aria-expanded={!fold.isFolded}
          className={cn(
            // As wide as FOLD_ROOM with its margins, and in that room.
            "-mr-1.5 -ml-3.5 flex h-control w-5 shrink-0 items-center justify-center text-muted hover:text-text",
            fold.isFolded && "-rotate-90",
          )}
          onClick={fold.onFold}
        >
          <Icon name="down" />
        </button>
      )}
      <div className="min-w-0 flex-1">
        <Described id={descriptionId} name={name} description={description}>
          <button
            ref={button}
            type="button"
            data-row={isCurrent === undefined ? undefined : ""}
            tabIndex={isCurrent === false ? -1 : undefined}
            aria-current={isSelected}
            aria-disabled={whyNot !== undefined || undefined}
            title={whyNot}
            className={cn(
              "w-full rounded-control px-2 text-left",
              isHeading && "font-semibold",
              isFaint && "opacity-50",
            )}
            onClick={onClick}
            onDoubleClick={onDoubleClick}
          >
            <span
              // An indented row has little room for the name once the actions are beside it.
              title={depth > 0 && whyNot === undefined && !description?.trim() ? name : undefined}
              className={cn(
                "flex h-control items-center gap-2.5",
                // In a narrow panel the tag is under the name, which would have no room beside it.
                tag && "@max-[12.125rem]/row:mb-4.5",
                // The eye of what is hidden is always there.
                hasMessage && isFaint && "pr-8",
                hasMessage && Boolean(actions) && "group-hover/row:pr-24",
              )}
            >
              <Icon name={icon} />
              <span className="relative flex min-w-0 items-center gap-2.5">
                <span className="truncate">{name}</span>
                {tag && (
                  <span
                    title={tag.meaning}
                    className="shrink-0 rounded-control border border-current px-1 text-small leading-4 font-normal text-muted @max-[12.125rem]/row:absolute @max-[12.125rem]/row:top-full @max-[12.125rem]/row:left-0"
                  >
                    <span aria-hidden="true">{tag.text}</span>
                    <span className="sr-only">, {tag.meaning}</span>
                  </span>
                )}
              </span>
              {marks?.map((mark) => (
                <span
                  key={mark.icon}
                  title={mark.name}
                  className="shrink-0 text-muted [&_svg]:size-3.5"
                >
                  <Icon name={mark.icon} />
                  <span className="sr-only">, {mark.name.toLowerCase()}</span>
                </span>
              ))}
              {(isFlagged || flags > 0) && (
                <span
                  className="ml-auto flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-warning px-1 text-small leading-none font-bold text-on-tip"
                  title={flagged}
                >
                  <span aria-hidden="true">{flags > 1 ? flags : "!"}</span>
                  {flagged && <span className="sr-only">, {flagged}</span>}
                </span>
              )}
            </span>
            {detail && (
              <span className="-mt-1 block truncate pb-1.5 pl-7.5 text-small text-muted">
                {detail}
              </span>
            )}
            {note && (
              <span className="-mt-1 block pb-1.5 pl-7.5 text-small text-muted">{note}</span>
            )}
            {problems.map((problem) => (
              <span key={problem} className="block pb-1.5 pl-7.5 text-small text-error-text">
                <Said text={problem} />
              </span>
            ))}
          </button>
        </Described>
        {fix && (
          <Button
            variant="link"
            // It would stick out of a narrow list.
            className="mb-1 ml-7 @max-[7rem]/row:ml-0"
            aria-label={`${fix.name}: ${name}`}
            onClick={fix.run}
          >
            {fix.name}
          </Button>
        )}
      </div>
      {/* Beside a message it would wrap in another way, and move the button that you go to click. */}
      {hasMessage ? <div className="absolute top-0 right-0 flex">{actions}</div> : actions}
    </div>
  );
}
