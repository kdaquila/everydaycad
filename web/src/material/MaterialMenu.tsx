import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import type { EcadFile, Material, Part } from "@/format";
import { MenuAction } from "@/pieces/MenuAction";
import { changeMaterial, separateMaterial } from "@/state/file";
import {
  familyOf,
  lookOf,
  materialName,
  materialOn,
  ownMaterial,
  shadeMaterial,
} from "@/state/materials";

import { askToDelete } from "./MaterialField";
import { startNaming } from "./state";

/** What a row has no room for in a narrow panel, as text. */
function Facts({ file, material }: { file: EcadFile; material: Material }) {
  const { color } = lookOf(file, material);
  return (
    <span className="flex items-center gap-2">
      {familyOf(material)}
      {!ownMaterial(file, material) && (
        <span
          role="img"
          aria-label={`Color ${color}`}
          className="h-3 w-6 rounded-sm border border-border"
          style={{ background: color }}
        />
      )}
    </span>
  );
}

/** The menu of a row in the table. */
export function MaterialMenu({
  file,
  material,
  row,
  isNarrow,
  parts,
  x,
  y,
  onClose,
}: {
  file: EcadFile;
  material: Material;
  /** Its row, which has the base and the colors, also where a narrow panel doesn't show them. */
  row: HTMLElement | null;
  isNarrow: boolean;
  /** The selected parts. */
  parts: Part[];
  x: number;
  y: number;
  onClose: () => void;
}) {
  const own = ownMaterial(file, material);
  const name = materialName(file, material);
  const having = parts.filter(({ id }) => materialOn(file, id) === material).map(({ id }) => id);
  const press = (control: string) => row?.querySelector<HTMLElement>(control)?.click();
  const anchor = { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) };
  return (
    <DropdownMenu defaultOpen onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DropdownMenuContent anchor={anchor} aria-label={name}>
        {isNarrow && (
          <>
            <DropdownMenuGroup label={<Facts file={file} material={material} />}>
              {own && (
                <>
                  <MenuAction
                    icon="materials"
                    name={`Base: ${materialName(null, own.base)}`}
                    onClick={() => press("[data-base] button")}
                  />
                  <MenuAction
                    icon="shaded"
                    name="Simple color"
                    onClick={() => press("[data-color=Simple]")}
                  />
                  <MenuAction
                    icon="materials"
                    name="Realistic color"
                    onClick={() => press("[data-color=Realistic]")}
                  />
                </>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        )}
        {own ? (
          <>
            <MenuAction
              icon="rename"
              name="Rename"
              shortcut="F2"
              onClick={() => startNaming(material)}
            />
            <MenuAction
              icon="copy"
              name="Make a separate copy"
              help="Makes another one that looks the same. Of the parts that have this one, those that are selected get the copy."
              onClick={() => startNaming(separateMaterial(having, material))}
            />
            {own.shaded_color && (
              <MenuAction
                icon="shaded"
                name="Same color for Simple"
                help="Simple shows the color of Realistic again."
                onClick={() => changeMaterial((now) => shadeMaterial(now, material, undefined))}
              />
            )}
            <DropdownMenuSeparator />
            <MenuAction
              icon="delete"
              name="Delete"
              shortcut="Del"
              onClick={() => askToDelete(material)}
            />
          </>
        ) : (
          <MenuAction
            icon="copy"
            name="Copy to customize"
            help={`Makes a material of your own that looks like this one, with ${name} as its base. You can change its name, base and colors.`}
            onClick={() => startNaming(separateMaterial([], material))}
          />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
