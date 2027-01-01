import { type ReactNode, useEffect, useState } from "react";

import { DropdownMenu, DropdownMenuContent } from "@/components/ui/dropdown-menu";
import type { Material } from "@/format";
import { useSelection } from "@/model/selection";
import { MenuAction } from "@/pieces/MenuAction";
import { useServer } from "@/server/store";
import { customMaterial, removeMaterial, setMaterial, useCurrentDocument } from "@/state/file";
import { isBuiltIn, materialName, materialOn, partsWith } from "@/state/materials";

import { areFollowing, type Chosen, chosenParts, originalOf, shared } from "./chosen";
import { builtInGroups, Picker, PickerButton, type Picking } from "./MaterialPicker";
import { startNaming, useMaterials } from "./state";

/** What a copy has that goes by its original. It is no material, so it can't be the name of one. */
const AS_ORIGINAL = "";

/** Takes one out of the file. If parts have it, that is a question first. */
export function askToDelete(material: Material) {
  const { file } = useServer.getState();
  if (file && partsWith(file, material).length) useMaterials.setState({ doomed: material });
  else removeMaterial(material);
}

/** The material that these parts have, or null if they differ. */
const materialOf = ({ file, parts }: Chosen) =>
  shared(parts.map(({ id }) => materialOn(file, id))) ?? null;

/** Whether they are copies that all go by one and the same material of their originals. */
const isAsOriginal = (chosen: Chosen) =>
  typeof originalOf(chosen) === "string" && areFollowing(chosen.parts);

/** All that these parts can have. `renderPicker` shows it, and the menu of one of your own comes with that. */
function Choices({
  renderPicker,
  ...chosen
}: Chosen & {
  renderPicker: (picking: Picking) => ReactNode;
}) {
  const { file, parts } = chosen;
  const [menu, setMenu] = useState<{
    material: Material;
    x: number;
    y: number;
    close: () => void;
  }>();
  const ids = parts.map(({ id }) => id);
  const original = originalOf(chosen);
  const isFollowing = isAsOriginal(chosen);
  const current = materialOf(chosen);
  const groups = () => {
    const own = (file.materials ?? []).map(({ id, name }) => ({
      material: id,
      look: id,
      name,
      isOn: !isFollowing && current === id,
    }));
    const asOriginal = {
      material: AS_ORIGINAL,
      look: original ?? undefined,
      name: "As original",
      isOn: isFollowing,
    };
    return [
      ...(original === undefined ? [] : [{ title: "Copy", choices: [asOriginal] }]),
      ...(own.length ? [{ title: "Custom", choices: own }] : []),
      ...builtInGroups(isFollowing ? null : current),
    ];
  };
  const anchor = menu && { getBoundingClientRect: () => new DOMRect(menu.x, menu.y, 0, 0) };
  return (
    <>
      {renderPicker({
        file,
        groups,
        // Its name, base and colors are in the table.
        onCustom: () => startNaming(customMaterial(ids)),
        onPick: ({ material }) => setMaterial(ids, material || undefined),
        onMenu: (material, x, y, close) => {
          if (material && !isBuiltIn(material)) setMenu({ material, x, y, close });
        },
      })}
      {menu && (
        <DropdownMenu
          key={`${menu.material} ${menu.x} ${menu.y}`}
          defaultOpen
          onOpenChange={(isOpen) => !isOpen && setMenu(undefined)}
        >
          <DropdownMenuContent anchor={anchor}>
            <MenuAction
              icon="delete"
              name="Delete material"
              onClick={() => {
                menu.close();
                askToDelete(menu.material);
              }}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}

/** Shows the material of these parts, or that they differ. Click it for all the others. */
export function MaterialField(chosen: Chosen) {
  const { file } = chosen;
  const current = materialOf(chosen);
  const isLost =
    current !== null && !isBuiltIn(current) && !file.materials?.some(({ id }) => id === current);
  return (
    <div>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3">
        <span className="text-muted">Material</span>
        <Choices
          {...chosen}
          renderPicker={(picking) => (
            <PickerButton
              {...picking}
              label="Material"
              shown={current}
              name={current === null ? "Different materials" : materialName(file, current)}
              note={isAsOriginal(chosen) ? "(as original)" : undefined}
              className="bg-input"
            />
          )}
        />
      </div>
      {isLost && (
        <p className="mt-1 text-small wrap-anywhere text-error-text">
          The material “{current}” isn’t in this file. Pick another one.
        </p>
      )}
    </div>
  );
}

const closePicker = () => useMaterials.setState({ picking: undefined });

/** All materials for what is selected, where a menu was. */
export function MaterialPopup() {
  const at = useMaterials((state) => state.picking);
  const file = useServer((state) => state.file);
  const document = useCurrentDocument();
  const selected = useSelection((state) => state.selected);
  const parts = at ? chosenParts(document, selected) : [];
  // Without this it would come back with the next part that is selected.
  const isOver = at !== undefined && !parts.length;
  useEffect(() => {
    if (isOver) closePicker();
  }, [isOver]);
  if (!at || !file || !document || !parts.length) return null;
  const anchor = { getBoundingClientRect: () => new DOMRect(at.x, at.y, 0, 0) };
  return (
    <Choices
      {...{ file, document, parts }}
      renderPicker={(picking) => (
        <Picker
          isOpen
          anchor={anchor}
          onOpenChange={(isOpen) => !isOpen && closePicker()}
          picking={picking}
        />
      )}
    />
  );
}
