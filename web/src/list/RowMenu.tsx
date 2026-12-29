import { isMoved } from "@/move/placing";
import { commandOf, type CommandId, runCommand, whyNotRun } from "@/commands/commands";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { MenuAction } from "@/pieces/MenuAction";
import { isGroundOn } from "@/grouping/ground";
import { editRigidGroup } from "@/grouping/mode";
import { editJoint } from "@/joint/mode";
import { editLink } from "@/linking/mode";
import { showDocument } from "@/leaving/moves";
import { select } from "@/model/selection";
import { usedUp } from "@/state/combining";
import { homesOf, insertOf } from "@/state/copies";
import { currentDocument, openFile, useCurrentDocument } from "@/state/file";

import { openerOf } from "./actions";
import { jointKey, linkKey, partKey, partThing, rigidGroupKey, rowsOf } from "./rows";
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
      whyNot={whyNotRun(command)}
      onClick={() => runCommand(command)}
    />
  );
}

/** Shows the part that a copy was made of, in its own document. */
function GoToOriginal({ original }: { original: string }) {
  const file = openFile();
  const home = file && homesOf(file).get(original);
  if (!home) return null;
  return (
    <MenuAction
      icon="part"
      name="Go to original"
      help={`Opens ${home.name}. What you change there changes in every copy.`}
      onClick={() => {
        showDocument(home);
        if (currentDocument()?.id === home.id) select(partThing(original));
      }}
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
  const link = document.links?.find(({ id }) => key === linkKey(id));
  const group = document.rigid_groups?.find(({ id }) => key === rigidGroupKey(id));
  const editor = link
    ? () => editLink(link.id)
    : group
      ? () => editRigidGroup(group.id)
      : joint && (() => editJoint(joint.id));
  const open = step ? openerOf(step) : editor;
  const anchor = { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) };
  const made = document.parts.find(({ id }) => key === partKey(id))?.id;
  const insert = insertOf(document, step ? (step.kind === "insert" ? step.part : undefined) : made);
  const canPutBack = document.parts.some(
    (part) => isMoved(part) && key === partKey(part.id) && !usedUp(document).has(part.id),
  );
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
        {insert && <GoToOriginal original={insert.original} />}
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
        {kind === "part" && (
          <CommandAction id="ground" name={isGroundOn() ? "Unground" : "Ground"} />
        )}
        {kind === "part" && <CommandAction id="rigidGroup" />}
        {kind === "part" && <CommandAction id="duplicateWithJoints" />}
        {canPutBack && <CommandAction id="putBack" />}
        <DropdownMenuSeparator />
        <CommandAction id="delete" />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
