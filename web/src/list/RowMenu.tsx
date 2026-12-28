import { isMoved } from "@/move/placing";
import { commandOf, type CommandId, runCommand } from "@/commands/commands";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { MenuAction } from "@/pieces/MenuAction";
import { useCurrentDocument } from "@/state/file";
import { editJoint } from "@/joint/mode";

import { openerOf } from "./actions";
import { jointKey, partKey, rowsOf } from "./rows";
import { setFolded, useList } from "./state";

/** Commands work on what is selected, and opening the menu selects its row. */
function CommandAction({ id, name }: { id: CommandId; name?: string }) {
  const command = commandOf(id);
  return (
    <MenuAction
      icon={command.icon}
      name={name ?? command.name}
      shortcut={command.keys?.[0]}
      help={command.help}
      whyNot={command.whyNot?.()}
      onClick={() => runCommand(command)}
    />
  );
}

/** The menu of the row that was right-clicked, or whose button was clicked. */
export function RowMenu() {
  const menu = useList((state) => state.menu);
  const folded = useList((state) => state.folded);
  const document = useCurrentDocument();
  const row = menu && document && rowsOf(document).find(({ key }) => key === menu.key);
  if (!menu || !row) return null;
  const { key, x, y } = menu;
  const [kind] = key.split(" ");
  const step = kind === "step" && document.steps.find(({ id }) => key === `step ${id}`);
  const joint = document.joints.find(({ id }) => key === jointKey(id));
  const open = step ? openerOf(step) : joint && (() => editJoint(joint.id));
  const anchor = { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) };
  const canPutBack = document.parts.some((part) => isMoved(part) && key === partKey(part.id));
  const isFolded = folded.has(key);
  return (
    <DropdownMenu
      key={`${key} ${x} ${y}`}
      defaultOpen
      onOpenChange={(isOpen) => {
        if (!isOpen) useList.setState({ menu: undefined });
      }}
    >
      <DropdownMenuContent anchor={anchor}>
        {open && <MenuAction icon="dimension" name="Edit" shortcut="Enter" onClick={open} />}
        <CommandAction id="rename" />
        {row.canFold && (
          <MenuAction
            icon={isFolded ? "down" : "up"}
            name={isFolded ? "Unfold" : "Fold"}
            onClick={() => setFolded([key], !isFolded)}
          />
        )}
        <DropdownMenuSeparator />
        {kind === "step" && <CommandAction id="group" />}
        {(kind === "group" || (step && step.group !== undefined)) && (
          <CommandAction
            id="ungroup"
            name={kind === "group" ? "Ungroup" : "Take out of the group"}
          />
        )}
        {kind === "part" && <CommandAction id="material" />}
        {kind === "part" && <CommandAction id="movePart" />}
        {canPutBack && <CommandAction id="putBack" />}
        <DropdownMenuSeparator />
        <CommandAction id="delete" />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
