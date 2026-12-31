import { isMoved } from "@/move/placing";
import { commandOf, type CommandId, runCommand, whyNotRun } from "@/commands/commands";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import type { IconName } from "@/pieces/Icon";
import { MenuAction } from "@/pieces/MenuAction";
import { isGroundOn } from "@/grouping/ground";
import { editRigidGroup } from "@/grouping/mode";
import { editJoint } from "@/joint/mode";
import { showDocument } from "@/leaving/moves";
import { hasEye } from "@/hiding/eyes";
import { areHidden } from "@/hiding/mode";
import { isOrigin, whyBuiltIn } from "@/model/origin";
import { select } from "@/model/selection";
import { usedUp } from "@/state/combining";
import { homesOf, insertOf } from "@/state/copies";
import { currentDocument, openFile, useCurrentDocument } from "@/state/file";

import { openerOf, startRename } from "./actions";
import {
  jointKey,
  ORIGIN,
  partKey,
  partThing,
  REFERENCE,
  rigidGroupKey,
  rowsOf,
  SKETCHES,
} from "./rows";
import { setFolded, useList } from "./state";

/** Commands work on what is selected, and opening the menu selects its row. */
function CommandAction({ id, name, icon }: { id: CommandId; name?: string; icon?: IconName }) {
  const command = commandOf(id);
  return (
    <MenuAction
      icon={icon ?? command.icon}
      name={name ?? command.name}
      shortcut={command.keys?.[0]}
      help={command.help}
      whyNot={whyNotRun(command)}
      onClick={() => runCommand(command)}
    />
  );
}

/** Shows the part that a copy was made of, also if that is in another document. */
function GoToOriginal({ original }: { original: string }) {
  const file = openFile();
  const home = file && homesOf(file).get(original);
  if (!home) return null;
  return (
    <MenuAction
      icon="part"
      name="Go to original"
      help={
        home.id === currentDocument()?.id
          ? "Selects it. What you change on it changes on every copy."
          : `Opens ${home.name}. What you change there changes in every copy.`
      }
      onClick={() => {
        showDocument(home);
        if (currentDocument()?.id === home.id) select(partThing(original));
      }}
    />
  );
}

/**
 * The menu of the row that was right-clicked, or whose button was clicked. A sketch in the 3D view has the
 * same one, so it is there without the Outline too.
 */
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
  const group = document.rigid_groups?.find(({ id }) => key === rigidGroupKey(id));
  const editor = group ? () => editRigidGroup(group.id) : joint && (() => editJoint(joint.id));
  const open = step ? openerOf(step) : editor;
  const anchor = { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) };
  const part = document.parts.find(({ id }) => key === partKey(id));
  const made = part?.id;
  // A group of steps is only a name.
  const described = step || joint || group || part;
  const insert = insertOf(document, step ? (step.kind === "insert" ? step.part : undefined) : made);
  // What isn't in the file has nothing to change.
  const isFixed = ["built-in", ORIGIN, REFERENCE, SKETCHES].includes(kind!);
  const isBuiltIn = row.things.some(isOrigin);
  const steps = new Map(document.steps.map((each) => [each.id, each]));
  const canHide = row.things.some(
    (thing) => isOrigin(thing) || thing.kind === "part" || hasEye(steps.get(thing.name)),
  );
  const canPutBack = document.parts.some(
    (each) => isMoved(each) && key === partKey(each.id) && !usedUp(document).has(each.id),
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
        {isBuiltIn && (
          <MenuAction
            icon="dimension"
            name="Edit"
            whyNot={whyBuiltIn(row.things, "changed")}
            onClick={() => {}}
          />
        )}
        {insert && <GoToOriginal original={insert.original} />}
        <CommandAction id="rename" />
        {described && (
          <MenuAction
            icon="describe"
            name={described.description?.trim() ? "Edit description" : "Add description"}
            help="Says what it is. It shows when you hover over the name."
            onClick={() => startRename(key, true)}
          />
        )}
        {kind === "part" && <CommandAction id="copyName" />}
        {row.canFold && (
          <MenuAction
            icon={isFolded ? "down" : "up"}
            name={isFolded ? "Unfold" : "Fold"}
            onClick={() => setFolded([key], !isFolded)}
          />
        )}
        {canHide && (
          <>
            <DropdownMenuSeparator />
            <CommandAction
              id="hidePart"
              name={areHidden() ? "Show" : "Hide"}
              icon={areHidden() ? "shown" : "hidden"}
            />
            <CommandAction id="hideOthers" />
            <CommandAction id="showAll" />
          </>
        )}
        <DropdownMenuSeparator />
        {(kind === "step" || isFixed) && <CommandAction id="group" />}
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
