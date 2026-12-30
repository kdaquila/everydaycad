import { type KeyboardEvent, type MouseEvent, useRef, useState } from "react";

import { DropdownMenu, DropdownMenuContent } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Material } from "@/format";
import { LabelledRow } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { MenuAction } from "@/pieces/MenuAction";
import { setMaterial } from "@/state/file";
import { BUILT_IN, isBuiltIn, lookOf, materialName } from "@/state/materials";
import { ballsOf } from "@/view/swatches";

import { areFollowing, type Chosen, originalOf } from "./chosen";

/** As many as `grid-cols-4` puts beside each other. */
const COLUMNS = 4;

/** How far each key goes in the grid. */
const STEPS: Partial<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -COLUMNS,
  ArrowDown: COLUMNS,
};

function goThroughGrid(event: KeyboardEvent<HTMLElement>) {
  const step = STEPS[event.key];
  if (!step || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  const balls = [...event.currentTarget.querySelectorAll("button")];
  const at = balls.findIndex((ball) => ball === document.activeElement);
  const isInMenu = at < 0 && document.activeElement !== event.currentTarget;
  if (isInMenu) return;
  event.preventDefault(); // It would scroll.
  balls[at < 0 ? 0 : at + step]?.focus();
}

/** A picture of the material, or its plain color where the browser can't draw one. Without a color, a dashed ring. */
function Ball({ ball, color, isSmall }: { ball?: string; color?: string; isSmall?: boolean }) {
  if (!color)
    return <span className="m-1 size-10 rounded-full border border-dashed border-muted" />;
  if (ball) return <img src={ball} alt="" className={isSmall ? "size-6" : "size-12"} />;
  return (
    <span
      className={isSmall ? "m-0.5 size-5 rounded-full" : "m-1 size-10 rounded-full"}
      style={{ background: color }}
    />
  );
}

function Swatch({
  ball,
  color,
  isOn,
  children,
  onPick,
  onMenu,
}: {
  ball: string | undefined;
  /** Undefined if it stands for several materials. */
  color: string | undefined;
  isOn: boolean;
  children: string;
  onPick: (event: MouseEvent) => void;
  onMenu?: (x: number, y: number) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={isOn}
      title={children}
      className="flex min-w-0 flex-col items-center gap-0.5 rounded-control px-0.5 py-1.5 text-small text-muted hover:bg-raised hover:text-text aria-pressed:bg-raised aria-pressed:text-text aria-pressed:not-focus-visible:outline-2 aria-pressed:not-focus-visible:-outline-offset-2 aria-pressed:not-focus-visible:outline-accent"
      onClick={onPick}
      onContextMenu={(event) => {
        if (!onMenu) return;
        event.preventDefault();
        onMenu(event.clientX, event.clientY);
      }}
    >
      <Ball ball={ball} color={color} />
      <span className="line-clamp-2 max-w-full wrap-anywhere">{children}</span>
    </button>
  );
}

/** All that these parts can have. */
function Swatches({
  material: current,
  onPicked,
  onDelete,
  ...chosen
}: Chosen & {
  material: Material | null;
  onPicked: (event: MouseEvent) => void;
  onDelete: (material: Material) => void;
}) {
  const { file, parts } = chosen;
  const [menu, setMenu] = useState<{ material: Material; x: number; y: number }>();
  const original = originalOf(chosen);
  const isFollowing = Boolean(original) && areFollowing(parts);
  const choices = [...BUILT_IN, ...(file.materials ?? []).map(({ id }) => id)];
  const all = original ? [...choices, original] : choices;
  const balls = ballsOf(all.map((material) => lookOf(file, material)));
  const anchor = menu && { getBoundingClientRect: () => new DOMRect(menu.x, menu.y, 0, 0) };
  const pick = (material: Material | undefined, event: MouseEvent) => {
    setMaterial(
      parts.map(({ id }) => id),
      material,
    );
    onPicked(event);
  };
  return (
    <fieldset aria-label="Materials" className="grid grid-cols-4 gap-1">
      {choices.map((material, index) => (
        <Swatch
          key={material}
          ball={balls[index]}
          color={lookOf(file, material).color}
          isOn={!isFollowing && current === material}
          onPick={(event) => pick(material, event)}
          onMenu={isBuiltIn(material) ? undefined : (x, y) => setMenu({ material, x, y })}
        >
          {materialName(file, material)}
        </Swatch>
      ))}
      {original !== undefined && (
        <Swatch
          ball={original === null ? undefined : balls.at(-1)}
          color={original === null ? undefined : lookOf(file, original).color}
          isOn={isFollowing}
          onPick={(event) => pick(undefined, event)}
        >
          As original
        </Swatch>
      )}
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
              onClick={() => onDelete(menu.material)}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </fieldset>
  );
}

/** Shows the material of these parts, or that they differ. Click it for all the others. */
export function MaterialField({
  material,
  onDelete,
  ...chosen
}: Chosen & {
  /** Null if they have different ones. */
  material: Material | null;
  onDelete: (material: Material) => void;
}) {
  const { file, parts } = chosen;
  const [isOpen, setIsOpen] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  /** Then the field gets the focus back. After a click, the view has the keys, as everywhere. */
  const isPickedByKey = useRef(false);
  const look = material === null ? undefined : lookOf(file, material);
  const name = material === null ? "Different materials" : materialName(file, material);
  const isFollowing = material !== null && areFollowing(parts);
  const says = isFollowing ? `${name} (as original)` : name;
  return (
    <LabelledRow stacks label="Material">
      <Popover
        open={isOpen}
        onOpenChange={(open) => {
          isPickedByKey.current = false;
          setIsOpen(open);
        }}
      >
        <PopoverTrigger
          aria-label={`Material: ${says}`}
          title={says}
          className="flex min-h-control w-full min-w-0 items-center gap-1.5 rounded-control border border-border bg-input px-1.5 py-0.5 text-left hover:bg-raised aria-expanded:bg-raised"
        >
          {look && (
            <span className="shrink-0">
              <Ball isSmall ball={ballsOf([look])[0]} color={look.color} />
            </span>
          )}
          {/* Apart from the name, so that a long one never hides that it is the original's. */}
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1 leading-tight">
            <span className="line-clamp-2 wrap-anywhere">{name}</span>
            {isFollowing && <span className="text-small text-muted">(as original)</span>}
          </span>
          <Icon name="down" />
        </PopoverTrigger>
        <PopoverContent
          ref={grid}
          aria-label="Materials"
          onKeyDown={goThroughGrid}
          className="w-80 max-w-(--available-width) min-w-0 outline-none"
          finalFocus={(closedBy) => closedBy === "keyboard" || isPickedByKey.current}
          initialFocus={() =>
            // Without a marked one, none should look like it. The first arrow key goes to the first ball.
            grid.current?.querySelector<HTMLElement>("[aria-pressed=true]") ?? grid.current
          }
        >
          <Swatches
            {...chosen}
            material={material}
            onPicked={({ detail }) => {
              isPickedByKey.current = detail === 0;
              setIsOpen(false);
            }}
            onDelete={(each) => {
              setIsOpen(false);
              onDelete(each);
            }}
          />
        </PopoverContent>
      </Popover>
    </LabelledRow>
  );
}
