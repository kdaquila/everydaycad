import { useEffect, useState } from "react";

import { DropdownMenu, DropdownMenuContent } from "@/components/ui/dropdown-menu";
import type { Material } from "@/format";
import { useSelection } from "@/model/selection";
import { MenuAction } from "@/pieces/MenuAction";
import { useServer } from "@/server/store";
import { customMaterial, removeMaterial, setMaterial, useCurrentDocument } from "@/state/file";
import { isBuiltIn, materialOn, partsWith } from "@/state/materials";

import { areFollowing, type Chosen, chosenParts, originalOf, shared } from "./chosen";
import { builtInGroups, Picker } from "./MaterialPicker";
import { startNaming, useMaterials } from "./state";

/** What a copy has that goes by its original. It is no material, so it can't be the name of one. */
const AS_ORIGINAL = "";

/** Takes one out of the file. If parts have it, that is a question first. */
export function askToDelete(material: Material) {
  const { file } = useServer.getState();
  if (file && partsWith(file, material).length) useMaterials.setState({ doomed: material });
  else removeMaterial(material);
}

/** All that these parts can have, with what they have now marked. Nothing is if they differ. */
function groupsFor(chosen: Chosen) {
  const { file, parts } = chosen;
  const original = originalOf(chosen);
  // Copies that all go by one and the same material of their originals.
  const isFollowing = typeof original === "string" && areFollowing(parts);
  const current = isFollowing
    ? null
    : (shared(parts.map(({ id }) => materialOn(file, id))) ?? null);
  const own = (file.materials ?? []).map(({ id, name }) => ({
    material: id,
    look: id,
    name,
    isOn: current === id,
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
    ...builtInGroups(current),
  ];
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
  return <Choices {...{ file, document, parts }} at={at} />;
}

/** The picker, and the menu that one of your own has in there. */
function Choices({ at, ...chosen }: Chosen & { at: { x: number; y: number } }) {
  const { file, parts } = chosen;
  const [menu, setMenu] = useState<{ material: Material; x: number; y: number }>();
  const ids = parts.map(({ id }) => id);
  const anchorAt = ({ x, y }: typeof at) => ({
    getBoundingClientRect: () => new DOMRect(x, y, 0, 0),
  });
  return (
    <>
      <Picker
        isOpen
        anchor={anchorAt(at)}
        onOpenChange={(isOpen) => !isOpen && closePicker()}
        picking={{
          file,
          groups: () => groupsFor(chosen),
          // Its name, base and colors are in the table.
          onCustom: () => startNaming(customMaterial(ids)),
          onPick: ({ material }) => setMaterial(ids, material || undefined),
          onMenu: (material, x, y) => {
            if (material && !isBuiltIn(material)) setMenu({ material, x, y });
          },
        }}
      />
      {menu && (
        <DropdownMenu
          key={`${menu.material} ${menu.x} ${menu.y}`}
          defaultOpen
          onOpenChange={(isOpen) => !isOpen && setMenu(undefined)}
        >
          <DropdownMenuContent anchor={anchorAt(menu)}>
            <MenuAction
              icon="delete"
              name="Delete material"
              onClick={() => {
                closePicker();
                askToDelete(menu.material);
              }}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}
