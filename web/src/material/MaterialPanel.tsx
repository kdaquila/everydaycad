import { cn } from "cn";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { commandOf, runCommand } from "@/commands/commands";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import type { EcadDocument, EcadFile, Material, Part } from "@/format";
import { type Picked, useSelection } from "@/model/selection";
import { EmptyState } from "@/pieces/EmptyState";
import { LabelledRow } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { MenuAction } from "@/pieces/MenuAction";
import { useServer } from "@/server/store";
import { homesOf, insertOf } from "@/state/copies";
import {
  removeMaterial,
  renameMaterial,
  separateMaterial,
  setColor,
  setMaterial,
  useCurrentDocument,
} from "@/state/file";
import {
  BUILT_IN,
  isBuiltIn,
  lookOf,
  materialName,
  materialOn,
  ownMaterial,
  partsAlong,
  partsWith,
  type Section,
} from "@/state/materials";
import { isShown, useWindow } from "@/state/window";
import { ballsOf } from "@/view/swatches";
import { useView } from "@/view/view";

import { stopTrying, tryColor, useTrying } from "./trying";

/** The parts that have something selected on them. With only one part, there is nothing to pick. */
function chosenParts(document: EcadDocument | undefined, selected: Picked[]): Part[] {
  const parts = document?.parts ?? [];
  const ids = new Set(selected.map(({ part }) => part));
  const chosen = parts.filter(({ id }) => ids.has(id));
  return !chosen.length && parts.length === 1 ? parts : chosen;
}

/** What all of them have in common, or null if they differ. */
function shared<Value>(values: Value[]) {
  return values.every((value) => value === values[0]) ? values[0] : null;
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
  color: string;
  isOn: boolean;
  children: string;
  onPick: () => void;
  onMenu?: (x: number, y: number) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={isOn}
      title={children}
      className="flex min-w-0 flex-col items-center gap-0.5 rounded-control px-0.5 py-1.5 text-small text-muted hover:bg-raised hover:text-text aria-pressed:bg-raised aria-pressed:text-text aria-pressed:outline-2 aria-pressed:-outline-offset-2 aria-pressed:outline-accent"
      onClick={onPick}
      onContextMenu={(event) => {
        if (!onMenu) return;
        event.preventDefault();
        onMenu(event.clientX, event.clientY);
      }}
    >
      {ball ? (
        <img src={ball} alt="" className="size-12" />
      ) : (
        <span className="m-1 size-10 rounded-full" style={{ background: color }} />
      )}
      <span className="line-clamp-2 max-w-full wrap-anywhere">{children}</span>
    </button>
  );
}

interface Chosen {
  file: EcadFile;
  document: EcadDocument;
  parts: Part[];
}

/** The material that the originals of these copies have, if it is the same one and all of them are copies. */
function originalOf({ file, document, parts }: Chosen) {
  const originals = parts.map(({ id }) => insertOf(document, id)?.original);
  const isThere = originals.every((id) => id !== undefined && homesOf(file).has(id));
  return isThere ? (shared(originals.map((id) => materialOn(file, id!))) ?? undefined) : undefined;
}

function Swatches({ onDelete, ...chosen }: Chosen & { onDelete: (material: Material) => void }) {
  const { file, parts } = chosen;
  const [menu, setMenu] = useState<{ material: Material; x: number; y: number }>();
  const ids = parts.map(({ id }) => id);
  const picked = shared(parts.map(({ material }) => material ?? null));
  const original = originalOf(chosen);
  const choices = [...BUILT_IN, ...(file.materials ?? []).map(({ id }) => id)];
  const all = original === undefined ? choices : [...choices, original];
  const balls = ballsOf(all.map((material) => lookOf(file, material)));
  const anchor = menu && { getBoundingClientRect: () => new DOMRect(menu.x, menu.y, 0, 0) };
  return (
    <fieldset
      aria-label="Materials"
      className="grid grid-cols-3 gap-1 @md:grid-cols-[repeat(auto-fill,minmax(5rem,1fr))]"
    >
      {choices.map((material, index) => (
        <Swatch
          key={material}
          ball={balls[index]}
          color={lookOf(file, material).color}
          isOn={picked === material}
          onPick={() => setMaterial(ids, material)}
          onMenu={isBuiltIn(material) ? undefined : (x, y) => setMenu({ material, x, y })}
        >
          {materialName(file, material)}
        </Swatch>
      ))}
      {original !== undefined && (
        <Swatch
          ball={balls.at(-1)}
          color={lookOf(file, original).color}
          isOn={parts.every(({ material }) => material === undefined)}
          onPick={() => setMaterial(ids, undefined)}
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

/** Saves the color that was being picked, if there is one. */
function keepTried() {
  const { parts, section, color } = useTrying.getState();
  stopTrying();
  if (color) setColor(parts, section, color);
}

function ColorField({
  file,
  parts,
  section,
  saved,
}: Pick<Chosen, "file" | "parts"> & { section: Section; saved: string }) {
  const input = useRef<HTMLInputElement>(null);
  const tried = useTrying(({ look }) => look?.[section === "shaded" ? "shaded" : "color"]);
  // React calls every move of the mouse in the color window a change. This is when it closes.
  useEffect(() => {
    const field = input.current;
    const keep = () => {
      keepTried();
      field?.blur();
    };
    field?.addEventListener("change", keep);
    return () => {
      field?.removeEventListener("change", keep);
      stopTrying();
    };
  }, []);
  return (
    <LabelledRow label="Color">
      <input
        ref={input}
        type="color"
        aria-label={section === "shaded" ? "Shaded color" : "Realistic color"}
        className="h-control w-full cursor-pointer rounded-control border border-border bg-input p-1"
        value={tried ?? saved}
        onChange={({ target }) => {
          // Esc in the color window puts back what was there.
          if (target.value === saved) stopTrying();
          else
            tryColor(
              file,
              parts.map(({ id }) => id),
              section,
              target.value,
            );
        }}
        onBlur={keepTried} // A click beside the window comes here first.
      />
    </LabelledRow>
  );
}

function SectionOf({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <h3 className="text-small text-muted">{title}</h3>
      {children}
    </section>
  );
}

function NameField({ material, name }: { material: Material; name: string }) {
  const field = useRef<HTMLInputElement>(null);
  const keep = () => {
    const typed = field.current?.value.trim();
    if (typed && typed !== name) renameMaterial(material, typed);
    else if (field.current) field.current.value = name;
  };
  return (
    <LabelledRow label="Material">
      <Input
        key={`${material} ${name}`}
        ref={field}
        defaultValue={name}
        onBlur={keep}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== "Escape") return;
          event.stopPropagation();
          if (event.key === "Escape") event.currentTarget.value = name;
          event.currentTarget.blur();
        }}
      />
    </LabelledRow>
  );
}

const count = (number: number) => `${number} ${number === 1 ? "part" : "parts"}`;

/** The one material that all of these parts have, and what can be changed about it. */
function OneMaterial({
  material,
  onDelete,
  ...chosen
}: Chosen & { material: Material; onDelete: (material: Material) => void }) {
  const { file, parts } = chosen;
  const own = ownMaterial(file, material);
  const look = lookOf(file, material);
  const name = materialName(file, material);
  const ids = parts.map(({ id }) => id);
  const users = own ? partsWith(file, material) : [];
  const isLost = !own && !isBuiltIn(material);
  const isFollowing = parts.every((part) => part.material === undefined);
  const along = partsAlong(file, ids);
  // Copies that go by these parts would only come along to a separate one.
  const isShared = users.length > along.length;
  const fields = { file, parts };
  return (
    <>
      {isLost ? (
        <p className="text-small text-error-text">
          The material “{material}” isn’t in this file. Pick another one.
        </p>
      ) : own ? (
        <NameField material={material} name={name} />
      ) : (
        <LabelledRow label="Material">
          <span className="truncate">{name}</span>
        </LabelledRow>
      )}
      {isFollowing && (
        <p className="text-small text-muted">
          {name}, as {parts.length === 1 ? "its original" : "their originals"}.
        </p>
      )}
      <SectionOf title="Shaded">
        <ColorField {...fields} section="shaded" saved={look.shaded} />
        {own?.shaded && (
          <Button
            variant="link"
            className="justify-start px-0"
            onClick={() => setColor(ids, "shaded", undefined)}
          >
            Same as Realistic
          </Button>
        )}
      </SectionOf>
      <SectionOf title="Realistic">
        <ColorField {...fields} section="realistic" saved={look.color} />
      </SectionOf>
      {own ? (
        <div className="flex flex-col items-start">
          <p className="text-small text-muted">Used by {count(users.length)}</p>
          {isShared && (
            <Button variant="link" className="px-0" onClick={() => separateMaterial(ids, material)}>
              Make a separate copy
            </Button>
          )}
          <Button variant="link" className="px-0" onClick={() => onDelete(material)}>
            Delete material
          </Button>
        </div>
      ) : (
        <p className="text-small text-muted">
          Another color makes a material of your own for{" "}
          {parts.length === 1 ? "this part" : "these parts"}
          {along.length > parts.length && " and the copies that follow"}.
        </p>
      )}
    </>
  );
}

/** Asks before a material goes that parts have. */
function DeleteQuestion({
  file,
  document,
  material,
  onClose,
}: Omit<Chosen, "parts"> & { material: Material; onClose: () => void }) {
  const users = partsWith(file, material);
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => yes.current?.focus(), []);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    onClose();
  };
  return (
    <section
      role="alertdialog"
      aria-label={`Delete ${materialName(file, material)}?`}
      className="flex flex-col gap-1 rounded-control bg-raised p-2"
    >
      <p className="font-semibold wrap-anywhere">Delete {materialName(file, material)}?</p>
      <p>{users.length === 1 ? "This part gets" : "These parts get"} Plain instead:</p>
      <ul className="scrollbar-room max-h-40 overflow-y-auto">
        {users.map(({ part, document: home }) => (
          <li key={part.id} className="flex gap-2 py-0.5">
            <Icon name="part" />
            <span className="min-w-0 wrap-anywhere">
              {part.name}
              {home.id !== document.id && (
                <span className="text-small text-muted"> in {home.name}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex gap-1">
        <Button
          ref={yes}
          variant="main"
          onKeyDown={onKeyDown}
          onClick={() => {
            removeMaterial(material);
            onClose();
          }}
        >
          Delete
        </Button>
        <Button onClick={onClose} onKeyDown={onKeyDown}>
          Keep it
        </Button>
      </div>
    </section>
  );
}

function Choices(chosen: Chosen) {
  const { file, document, parts } = chosen;
  const isRealistic = useView((view) => view.shading === "realistic");
  const realistic = commandOf("realistic");
  const [asked, setAsked] = useState<Material>();
  const material = useMemo(
    () => shared(parts.map(({ id }) => materialOn(file, id))),
    [file, parts],
  );
  const onDelete = (each: Material) =>
    partsWith(file, each).length ? setAsked(each) : removeMaterial(each);
  return (
    <div className="flex flex-col gap-2 px-2.5 py-2">
      <p className="truncate font-semibold">
        {parts.length === 1 ? parts[0]?.name : `${parts.length} parts`}
      </p>
      <Swatches {...chosen} onDelete={onDelete} />
      {asked !== undefined && ownMaterial(file, asked) && (
        <DeleteQuestion
          key={`delete ${asked}`} // Not the same as that of the material below.
          {...{ file, document }}
          material={asked}
          onClose={() => setAsked(undefined)}
        />
      )}
      {material ? (
        <OneMaterial key={material} {...chosen} material={material} onDelete={onDelete} />
      ) : (
        <p className="text-small text-muted">These parts have different materials.</p>
      )}
      <Button
        variant="link"
        className={cn("justify-start px-0", isRealistic && "hidden")}
        onClick={() => runCommand(realistic)}
      >
        <Icon name={realistic.icon} />
        Show it in Realistic
      </Button>
    </div>
  );
}

/** The material of the selected parts, which alone decides how they look. */
export function MaterialPanel() {
  const document = useCurrentDocument();
  const file = useServer((state) => state.file);
  const selected = useSelection((state) => state.selected);
  const isSeen = useWindow((state) => isShown("material", state));
  const parts = chosenParts(document, selected);
  // The swatches take a moment to draw, so only when someone looks.
  if (isSeen && file && document && parts.length) return <Choices {...{ file, document, parts }} />;
  if (!document) return null;
  return (
    <EmptyState title="No part selected">
      Click a part to give it a material. Hold Shift to pick more than one.
    </EmptyState>
  );
}
