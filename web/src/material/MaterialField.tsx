import { useState } from "react";

import { DropdownMenu, DropdownMenuContent } from "@/components/ui/dropdown-menu";
import type { Material } from "@/format";
import { MenuAction } from "@/pieces/MenuAction";
import { customMaterial, setMaterial } from "@/state/file";
import { isBuiltIn, materialName } from "@/state/materials";

import { areFollowing, type Chosen, originalOf } from "./chosen";
import { builtInGroups, PickerField } from "./MaterialPicker";

/** What a copy has that goes by its original. It is no material, so it can't be the name of one. */
const AS_ORIGINAL = "";

/** Shows the material of these parts, or that they differ. Click it for all the others. */
export function MaterialField({
  material: current,
  onDelete,
  ...chosen
}: Chosen & {
  /** Null if they have different ones. */
  material: Material | null;
  onDelete: (material: Material) => void;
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
  const isFollowing = original !== undefined && areFollowing(parts);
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
      <PickerField
        label="Material"
        file={file}
        shown={current}
        name={current === null ? "Different materials" : materialName(file, current)}
        note={current !== null && areFollowing(parts) ? "(as original)" : undefined}
        groups={groups}
        onCustom={() => customMaterial(ids)}
        onPick={({ material }) => setMaterial(ids, material || undefined)}
        onMenu={(material, x, y, close) => {
          if (material && !isBuiltIn(material)) setMenu({ material, x, y, close });
        }}
      />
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
                onDelete(menu.material);
              }}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}
