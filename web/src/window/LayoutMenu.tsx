import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { commandOf } from "@/commands/commands";
import { Icon } from "@/pieces/Icon";
import { MenuAction } from "@/pieces/MenuAction";
import {
  bringBackLayout,
  canBringBack,
  deleteLayout,
  isChanged,
  MODEL,
  pickedLayout,
  startNaming,
  updateLayout,
  showLayout,
  useLayouts,
  whyNotChangeLayout,
} from "@/state/layouts";
import { say, useWindow } from "@/state/window";

import { CommandMenuItem } from "./CommandMenuItem";

/** Shows the layout that was picked last. Click it for the others, and to change them. */
export function LayoutMenu() {
  const layouts = useLayouts();
  const { name, ...arrangement } = pickedLayout(layouts);
  const hasChanged = useWindow((now) => isChanged(now, arrangement));
  const whyNot = whyNotChangeLayout();
  const mine = whyNot ? "layout" : name;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Layout: ${name}${hasChanged ? " (changed)" : ""}`}
        className="flex h-tool min-w-0 max-w-60 items-center gap-1.5 rounded-control bg-raised pr-1.5 pl-2.5 max-sm:px-2"
      >
        <span className="contents sm:hidden">
          <Icon name="layout" />
        </span>
        <span className="truncate max-sm:hidden">{name}</span>
        {hasChanged && <span className="text-muted max-lg:hidden">(changed)</span>}
        <span className="contents max-sm:hidden">
          <Icon name="down" />
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {[MODEL, ...layouts.saved.map((layout) => layout.name)].map((each) => (
          <MenuAction
            key={each}
            icon="layout"
            name={each}
            isOn={each === name}
            onClick={() => {
              say("");
              showLayout(each);
            }}
          />
        ))}
        <DropdownMenuSeparator />
        <CommandMenuItem command={commandOf("saveLayout")} />
        <MenuAction
          icon="save"
          name={`Update ${mine}`}
          help="Makes this layout the way the panels are now."
          whyNot={whyNot ?? (hasChanged ? undefined : "The panels are the way it was saved.")}
          onClick={updateLayout}
        />
        <MenuAction
          icon="rename"
          name={`Rename ${mine}`}
          whyNot={whyNot}
          onClick={() => startNaming("rename")}
        />
        <MenuAction
          icon="delete"
          name={`Delete ${mine}`}
          help="The panels stay as they are."
          whyNot={whyNot}
          onClick={deleteLayout}
        />
        {layouts.deleted && canBringBack(layouts) && (
          <MenuAction
            icon="undo"
            name={`Bring back ${layouts.deleted.name}`}
            onClick={bringBackLayout}
          />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
