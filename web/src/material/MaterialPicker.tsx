import { cn } from "cn";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { BuiltInMaterial, EcadFile, Material } from "@/format";
import { Icon } from "@/pieces/Icon";
import { aboutBuiltIn, BUILT_IN, lookOf, materialName } from "@/state/materials";
import { useBalls } from "@/view/swatches";

import { Ball } from "./Ball";
import { isFound } from "./finding";

/** As many as `grid-cols-5` puts beside each other. */
const COLUMNS = 5;

/** Which ball an arrow key goes to, or nothing if it goes back to the search field. */
function ballFrom(at: HTMLElement, key: string, groups: HTMLElement[][]) {
  const all = groups.flat();
  const next = { ArrowLeft: -1, ArrowRight: 1 }[key];
  if (next) return all[all.indexOf(at) + next] ?? at;
  const rows = groups.flatMap((balls) =>
    Array.from({ length: Math.ceil(balls.length / COLUMNS) }, (_, row) =>
      balls.slice(row * COLUMNS, (row + 1) * COLUMNS),
    ),
  );
  const row = rows.findIndex((balls) => balls.includes(at));
  const column = rows[row]!.indexOf(at);
  const other = rows[row + (key === "ArrowUp" ? -1 : 1)];
  if (!other) return key === "ArrowUp" ? undefined : at;
  return other[Math.min(column, other.length - 1)];
}

const ARROWS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]);

/** The arrow keys go through the balls, also from group to group. Any letter goes on searching. */
function onPickerKey(event: KeyboardEvent<HTMLElement>, search: HTMLInputElement | null) {
  if (event.ctrlKey || event.altKey || event.metaKey) return;
  const groups = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-balls]")].map(
    (group) => [...group.querySelectorAll<HTMLElement>("button")],
  );
  const all = groups.flat();
  const at = all.find((ball) => ball === document.activeElement);
  if (document.activeElement === search) {
    if (event.key !== "ArrowDown") return;
    event.preventDefault();
    (all.find((ball) => ball.ariaPressed === "true") ?? all[0])?.focus();
  } else if (at && ARROWS.has(event.key) && !event.shiftKey) {
    event.preventDefault(); // It would scroll.
    (ballFrom(at, event.key, groups) ?? search)?.focus();
  } else if (at && event.key.length === 1 && event.key !== " ") {
    search?.focus(); // The letter goes in there by itself.
  }
}

/** One thing to pick. */
export interface Choice {
  material: Material;
  /** Undefined if it stands for several materials. */
  look: Material | undefined;
  name: string;
  isOn: boolean;
}

export interface Group {
  title: string;
  choices: Choice[];
}

function Swatch({
  picture,
  color,
  isOn,
  children,
  onPick,
  onMenu,
}: {
  picture: string | undefined;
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
      <Ball picture={picture} color={color} />
      <span className="line-clamp-2 max-w-full wrap-anywhere">{children}</span>
    </button>
  );
}

/** The built-in ones, by what they are. */
export function builtInGroups(current: Material | null): Group[] {
  const titles = [...new Set(BUILT_IN.map((it) => aboutBuiltIn(it).group))];
  return titles.map((title) => ({
    title,
    choices: BUILT_IN.filter((it) => aboutBuiltIn(it).group === title).map((material) => ({
      material,
      look: material,
      name: materialName(null, material),
      isOn: material === current,
    })),
  }));
}

function Swatches({
  file,
  groups,
  search,
  onCustom,
  onPick,
  onMenu,
}: {
  file: EcadFile;
  groups: Group[];
  search: RefObject<HTMLInputElement | null>;
  onCustom?: (event: { detail: number }) => void;
  onPick: (choice: Choice, event: { detail: number }) => void;
  onMenu?: (material: Material, x: number, y: number) => void;
}) {
  const [typed, setTyped] = useState("");
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The one that the parts have.
    list.current?.querySelector("[aria-pressed=true]")?.scrollIntoView?.({ block: "center" });
  }, []);
  const looks = groups.flatMap(({ choices }) =>
    choices.flatMap(({ look }) => (look === undefined ? [] : lookOf(file, look))),
  );
  const pictureOf = useBalls(looks);
  const found = groups
    .map(({ title, choices }) => ({
      title,
      choices: choices.filter(
        ({ look, name }) =>
          !typed.trim() ||
          (look !== undefined && isFound(file, look, typed)) ||
          name.toLowerCase().includes(typed.trim().toLowerCase()),
      ),
    }))
    .filter(({ choices }) => choices.length);
  const [first] = found.flatMap(({ choices }) => choices);
  return (
    <>
      <div className="flex gap-1.5 p-1.5">
        <Input
          ref={search}
          placeholder="Search materials"
          aria-label="Search materials"
          className="flex-1"
          value={typed}
          onChange={({ target }) => {
            setTyped(target.value);
            if (list.current) list.current.scrollTop = 0;
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && typed.trim() && first) onPick(first, { detail: 0 });
          }}
        />
        {onCustom && (
          <Button className="border border-border" onClick={onCustom}>
            <Icon name="plus" />
            Custom material
          </Button>
        )}
      </div>
      <div ref={list} className="scrollbar-room min-h-0 overflow-y-auto px-1.5 pb-1.5">
        {found.map(({ title, choices }) => (
          <section key={title} aria-label={title}>
            <h3 className="px-1 pt-1.5 pb-0.5 text-small text-muted">{title}</h3>
            <div data-balls className="grid grid-cols-5 gap-1">
              {choices.map((choice) => {
                const look = choice.look === undefined ? undefined : lookOf(file, choice.look);
                return (
                  <Swatch
                    key={choice.name + choice.material}
                    picture={look && pictureOf(look)}
                    color={look?.color}
                    isOn={choice.isOn}
                    onPick={(event) => onPick(choice, event)}
                    onMenu={onMenu && ((x, y) => onMenu(choice.material, x, y))}
                  >
                    {choice.name}
                  </Swatch>
                );
              })}
            </div>
          </section>
        ))}
        {!found.length && <p className="px-1 py-1.5 text-muted">No material fits that.</p>}
      </div>
    </>
  );
}

/** What there is to pick from, and what happens then. */
export interface Picking {
  file: EcadFile;
  /** Only asked for once it is open. */
  groups: () => Group[];
  /** Makes a new one. Without this, there is no button for it. */
  onCustom?: () => void;
  onPick: (material: Choice) => void;
  /** For a right click on one. It closes the picker once something in the menu is picked. */
  onMenu?: (material: Material, x: number, y: number, close: () => void) => void;
}

/** All materials in a popup, which closes once one is picked. */
export function Picker({
  label = "Materials",
  isOpen,
  onOpenChange,
  anchor,
  picking: { file, groups, onCustom, onPick, onMenu },
  children,
}: {
  label?: string;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  /** Where it opens, if not at what is inside this. */
  anchor?: { getBoundingClientRect: () => DOMRect };
  picking: Picking;
  /** The button that opens it. */
  children?: ReactNode;
}) {
  const search = useRef<HTMLInputElement>(null);
  /** Then the field gets the focus back. After a click, the view has the keys, as everywhere. */
  const isPickedByKey = useRef(false);
  const close = ({ detail }: { detail: number }) => {
    isPickedByKey.current = detail === 0;
    onOpenChange(false);
  };
  return (
    <Popover
      open={isOpen}
      onOpenChange={(open) => {
        isPickedByKey.current = false;
        onOpenChange(open);
      }}
    >
      {children}
      <PopoverContent
        anchor={anchor}
        aria-label={label}
        onKeyDown={(event) => onPickerKey(event, search.current)}
        className="flex h-[min(var(--available-height),38rem)] w-104 max-w-(--available-width) min-w-0 flex-col overflow-hidden p-0 outline-none"
        finalFocus={(closedBy) => closedBy === "keyboard" || isPickedByKey.current}
        initialFocus={search}
      >
        <Swatches
          file={file}
          groups={groups()}
          search={search}
          onCustom={
            onCustom &&
            ((event) => {
              // What it opens has the focus after this.
              close({ detail: event.detail || 1 });
              onCustom();
            })
          }
          onPick={(choice, event) => {
            onPick(choice);
            close(event);
          }}
          onMenu={onMenu && ((material, x, y) => onMenu(material, x, y, () => onOpenChange(false)))}
        />
      </PopoverContent>
    </Popover>
  );
}

/** A button that shows a material, and opens all that there are to pick from. */
export function PickerButton({
  label,
  title,
  shown,
  name,
  note,
  className,
  tabIndex,
  ...picking
}: Picking & {
  label: string;
  /** What the popup is called. */
  title?: string;
  /** The one to show, or null if there are several. */
  shown: Material | null;
  name: string;
  /** More about it, which is never cut off. */
  note?: string;
  className?: string;
  tabIndex?: number;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const look = shown === null ? undefined : lookOf(picking.file, shown);
  const pictureOf = useBalls(look ? [look] : []);
  const says = note ? `${name} ${note}` : name;
  return (
    <Picker label={title} isOpen={isOpen} onOpenChange={setIsOpen} picking={picking}>
      <PopoverTrigger
        aria-label={`${label}: ${says}`}
        title={says}
        tabIndex={tabIndex}
        className={cn(
          "flex min-h-control w-full min-w-0 items-center gap-1.5 rounded-control border border-border px-1.5 py-0.5 text-left hover:bg-raised aria-expanded:bg-raised",
          className,
        )}
      >
        {look && (
          <span className="shrink-0">
            <Ball isSmall picture={pictureOf(look)} color={look.color} />
          </span>
        )}
        {/* Apart from the name, so that a long one never hides the note. */}
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1 leading-tight">
          <span className="line-clamp-2 wrap-anywhere">{name}</span>
          {note && <span className="text-small text-muted">{note}</span>}
        </span>
        <Icon name="down" />
      </PopoverTrigger>
    </Picker>
  );
}

/** What a material that someone made is like in all but its colors. */
export function BaseButton({
  file,
  of,
  base,
  onPick,
  ...button
}: {
  file: EcadFile;
  /** The name of that material. */
  of: string;
  base: BuiltInMaterial;
  onPick: (base: BuiltInMaterial) => void;
  className?: string;
  tabIndex?: number;
}) {
  return (
    <PickerButton
      {...button}
      label={`Base of ${of}`}
      title="Bases"
      file={file}
      shown={base}
      name={materialName(null, base)}
      groups={() => builtInGroups(base)}
      onPick={({ material }) => {
        const picked = BUILT_IN.find((it) => it === material);
        if (picked) onPick(picked);
      }}
    />
  );
}
