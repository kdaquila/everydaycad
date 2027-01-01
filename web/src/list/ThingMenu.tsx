import { useEffect } from "react";
import { create } from "zustand";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { areHidden } from "@/hiding/mode";
import { chosenParts, onParts, titleOf } from "@/material/chosen";
import { pickMaterial } from "@/material/state";
import { isIn, type Picked, select, useSelection } from "@/model/selection";
import { MenuAction } from "@/pieces/MenuAction";
import { useCurrentDocument } from "@/state/file";

import { showMenu } from "./actions";
import { CommandAction } from "./CommandAction";
import { partKey, partThing } from "./rows";

/** Where the menu of what is selected in the view is, in the window. */
const useThingMenu = create<{ at?: { x: number; y: number } }>(() => ({}));

/**
 * The menu of something in the view. That selects it, unless it already is, also with others. A whole
 * part has the same one as in the Outline.
 */
export function showThingMenu(thing: Picked, x: number, y: number) {
  const { selected } = useSelection.getState();
  const part = partThing(thing.part);
  if (isIn(selected, part)) {
    showMenu({ key: partKey(thing.part), things: [part] }, x, y);
    return;
  }
  if (!isIn(selected, thing)) select(thing);
  useThingMenu.setState({ at: { x, y } });
}

/** The menu of faces, edges and corners in the view. */
export function ThingMenu() {
  const at = useThingMenu((state) => state.at);
  const document = useCurrentDocument();
  const selected = useSelection((state) => state.selected);
  const parts = chosenParts(document, selected);
  // Without this it would come back with the next thing that is selected.
  const isOver = at !== undefined && !parts.length;
  useEffect(() => {
    if (isOver) useThingMenu.setState({ at: undefined });
  }, [isOver]);
  if (!at || !parts.length) return null;
  const { x, y } = at;
  const anchor = { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) };
  return (
    <DropdownMenu
      key={`${x} ${y}`}
      defaultOpen
      onOpenChange={(isOpen) => !isOpen && useThingMenu.setState({ at: undefined })}
    >
      <DropdownMenuContent anchor={anchor}>
        <DropdownMenuGroup label={titleOf(onParts(document, selected), parts)}>
          <MaterialAction x={x} y={y} />
          <CommandAction id="copyName" />
          <CommandAction id="zoomToSelection" />
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <CommandAction
          id="hidePart"
          name={areHidden() ? "Show" : "Hide"}
          icon={areHidden() ? "shown" : "hidden"}
        />
        <CommandAction id="hideOthers" />
        <CommandAction id="showAll" />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Shows all materials where the menu is, for the selected parts. */
export const MaterialAction = ({ x, y }: { x: number; y: number }) => (
  <MenuAction
    icon="materials"
    name="Material"
    help="Pick another one for the selected parts."
    onClick={() => pickMaterial(x, y)}
  />
);
