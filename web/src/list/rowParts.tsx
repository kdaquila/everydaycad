import { cn } from "cn";
import type { ComponentProps, MouseEvent } from "react";

import { Button } from "@/components/ui/button";
import { switchHidden, whyNotSwitch } from "@/hiding/mode";
import type { Picked } from "@/model/selection";
import { Icon } from "@/pieces/Icon";
import { indentOf } from "@/pieces/ListRow";
import { RenameField } from "@/pieces/RenameField";
import { say } from "@/state/window";

import { nextProblem, showMenu, stopRename } from "./actions";
import type { Row } from "./rows";
import { type ListName, setFolded, useList } from "./state";

/* What the rows of the Outline and of the Steps panel are made of. */

/** Shows the menu of a row at the mouse, or under what was used to ask for it. */
export function openMenu(event: MouseEvent, row: Pick<Row, "key" | "things">, list: ListName) {
  event.preventDefault();
  if (!row.things.length) return; // An empty folder has nothing to do anything with.
  // The menu key and the button have no place of their own.
  const box = event.currentTarget.getBoundingClientRect();
  const isAtMouse = event.type === "contextmenu" && event.clientX + event.clientY > 0;
  const [x, y] = isAtMouse ? [event.clientX, event.clientY] : [box.left, box.bottom];
  showMenu(row, x, y, list);
}

/**
 * Takes things out of the 3D view, and shows them again. For what is hidden it is always there. It is the
 * last one in every row, so that all of them are in one column.
 */
export function Eye({
  things,
  name,
  isHidden,
  switchedOff,
  meaning,
}: {
  things: Picked[];
  name: string;
  isHidden: boolean;
  /** What hides it, whatever this eye says, such as a switch in the View menu. */
  switchedOff?: string;
  /** What it does, if that is more than its name says. */
  meaning?: string;
}) {
  const label = `${isHidden ? "Show" : "Hide"} ${name}`;
  return (
    <Button
      size="icon"
      tabIndex={-1}
      aria-label={label}
      aria-disabled={switchedOff !== undefined}
      title={switchedOff ?? meaning ?? label}
      className={cn(
        "aria-disabled:text-unavailable aria-disabled:hover:bg-transparent",
        !isHidden && "hidden group-hover/row:inline-flex",
      )}
      onClick={() => {
        const problem = whyNotSwitch(things);
        if (problem) say(problem);
        else switchHidden(things);
      }}
    >
      <Icon name={isHidden ? "hidden" : "shown"} />
    </Button>
  );
}

/** They only show up under the mouse and on the selected row, as in the mockup. */
export function RowActions({
  name,
  things,
  rowKey,
  list,
  onEdit,
}: {
  name: string;
  things: Picked[];
  rowKey: string;
  list: ListName;
  onEdit?: () => void;
}) {
  return (
    <span className="hidden shrink-0 group-hover/row:flex has-focus-visible:flex">
      {onEdit && (
        <Button
          variant="link"
          tabIndex={-1}
          // In a narrow list, or deep in it, the name needs that room. A double click does the same.
          className="px-1 @max-[10rem]/row:hidden"
          aria-label={`Edit ${name}`}
          onClick={onEdit}
        >
          Edit
        </Button>
      )}
      <Button
        size="icon"
        tabIndex={-1}
        // A right click does the same.
        className="@max-[7rem]/row:hidden"
        aria-haspopup="menu"
        aria-label={`Options for ${name}`}
        onClick={(event) => openMenu(event, { key: rowKey, things }, list)}
      >
        <Icon name="more" />
      </Button>
    </span>
  );
}

/** The name of a row and its description, if it can have one, both ready to change. */
export function Rewording({
  depth = 0,
  hasFoldRoom,
  ...props
}: Omit<ComponentProps<typeof RenameField>, "onClose" | "isDescribing"> & {
  depth?: number;
  hasFoldRoom?: boolean;
}) {
  const isDescribing = useList((state) => state.isDescribing);
  return (
    <div style={{ paddingLeft: indentOf(depth, hasFoldRoom) }}>
      <RenameField {...props} isDescribing={isDescribing} onClose={stopRename} />
    </div>
  );
}

/** The button that folds a row, if there is anything in it. */
export const foldOf = (key: string, isFolded?: boolean) =>
  isFolded === undefined ? undefined : { isFolded, onFold: () => setFolded([key], !isFolded) };

/**
 * Goes from one step with a problem to the next, as they can be anywhere in a long list. It stays in
 * sight at the bottom, where it doesn't push the rows away when it comes and goes. Or else it is in line with
 * the other buttons above a list.
 */
export function Flagged({ rows, isInLine }: { rows: Row[]; isInLine?: boolean }) {
  const count = rows.length;
  if (!count) return null;
  const joints = rows.filter(({ things: [thing] }) => thing?.kind === "joint").length;
  const groups = rows.filter(({ things: [thing] }) => thing?.kind === "rigid_group").length;
  const alike = joints === count ? "joint" : groups === count ? "rigid group" : "thing";
  const what = joints + groups === 0 ? "step" : alike;
  return (
    <Button
      variant="link"
      className={cn(
        "gap-2.5 px-2",
        isInLine
          ? "min-w-0 shrink"
          : "sticky -bottom-2 z-10 flex h-auto min-h-tool w-full justify-start rounded-none bg-surface text-left whitespace-normal",
      )}
      onClick={nextProblem}
    >
      <span
        aria-hidden="true"
        className="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-warning text-small leading-none font-bold text-on-tip"
      >
        !
      </span>
      <span className={cn(isInLine && "truncate")}>
        {count === 1 ? `1 ${what} needs a look` : `${count} ${what}s need a look`}
      </span>
    </Button>
  );
}
