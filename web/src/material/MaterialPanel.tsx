import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { EcadDocument, EcadFile, Material, OwnMaterial, Part } from "@/format";
import { type Picked, useSelection } from "@/model/selection";
import { EmptyState } from "@/pieces/EmptyState";
import { LabelledRow } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { useServer } from "@/server/store";
import {
  changeMaterial,
  removeMaterial,
  renameMaterial,
  separateMaterial,
  useCurrentDocument,
} from "@/state/file";
import {
  colorMaterial,
  finishMaterial,
  isBuiltIn,
  lookOf,
  materialName,
  materialOn,
  ownMaterial,
  partsAlong,
  partsWith,
  shadeMaterial,
} from "@/state/materials";
import { isShown, useWindow } from "@/state/window";

import { type Chosen, shared } from "./chosen";
import { MaterialField } from "./MaterialField";
import { FinishField } from "./MaterialPicker";
import { keepTried, stopTrying, tryOut, useTrying } from "./trying";

/** The parts that have something selected on them. With only one part, there is nothing to pick. */
function chosenParts(document: EcadDocument | undefined, selected: Picked[]): Part[] {
  const parts = document?.parts ?? [];
  const ids = new Set(selected.map(({ part }) => part));
  const chosen = parts.filter(({ id }) => ids.has(id));
  return !chosen.length && parts.length === 1 ? parts : chosen;
}

function ColorField({
  label,
  saved,
  tried,
  onTry,
}: {
  label: "Simple" | "Realistic";
  saved: string;
  /** The one that is being picked. */
  tried: string | undefined;
  onTry: (color: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  // React calls every move of the mouse in the color window a change. This is when it closes.
  useEffect(() => {
    const field = input.current;
    const keep = () => {
      keepTried();
      field?.blur();
    };
    field?.addEventListener("change", keep);
    return () => field?.removeEventListener("change", keep);
  }, []);
  return (
    <LabelledRow label={label}>
      <input
        ref={input}
        type="color"
        aria-label={`${label} color`}
        className="h-control w-full cursor-pointer rounded-control border border-border bg-input p-1"
        value={tried ?? saved}
        onChange={({ target }) => {
          // Esc in the color window puts back what was there.
          if (target.value === saved) stopTrying();
          else onTry(target.value);
        }}
        onBlur={keepTried} // A click beside the window comes here first.
      />
    </LabelledRow>
  );
}

/** One for each way to show parts. What is being picked shows at once, and is saved when it is done. */
function Colors({ file, own }: { file: EcadFile; own: OwnMaterial }) {
  const { id } = own;
  const saved = lookOf(file, id);
  const tried = useTrying(({ look }) => look);
  useEffect(() => stopTrying, []);
  return (
    <section aria-label="Colors" className="flex flex-col gap-1">
      <h3 className="text-small text-muted">Colors</h3>
      <ColorField
        label="Simple"
        saved={saved.shaded}
        tried={tried?.shaded}
        onTry={(color) => tryOut(file, id, (now) => shadeMaterial(now, id, color))}
      />
      <ColorField
        label="Realistic"
        saved={saved.color}
        tried={tried?.color}
        onTry={(color) => tryOut(file, id, (now) => colorMaterial(now, id, color))}
      />
      {own.shaded_color && (
        <Button
          variant="link"
          className="self-start px-0"
          onClick={() => changeMaterial((now) => shadeMaterial(now, id, undefined))}
        >
          Same color for Simple
        </Button>
      )}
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
    <LabelledRow stacks label="Name">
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

/** All that can be changed about a material that someone made. */
function OwnOne({
  own,
  file,
  parts,
  onDelete,
}: Chosen & { own: OwnMaterial; onDelete: (material: Material) => void }) {
  const { id } = own;
  const ids = parts.map((part) => part.id);
  const users = partsWith(file, id);
  // Copies that go by these parts would only come along to a separate one.
  const isShared = users.length > partsAlong(file, ids).length;
  return (
    <>
      <NameField material={id} name={own.name} />
      <FinishField
        file={file}
        finish={own.finish}
        onPick={(finish) => {
          if (finish !== own.finish) changeMaterial((now) => finishMaterial(now, id, finish));
        }}
      />
      <Colors file={file} own={own} />
      <div className="flex flex-col items-start">
        <p className="text-small text-muted">Used by {count(users.length)}</p>
        {isShared && (
          <Button variant="link" className="px-0" onClick={() => separateMaterial(ids, id)}>
            Make a separate copy
          </Button>
        )}
        <Button variant="link" className="px-0" onClick={() => onDelete(id)}>
          Delete material
        </Button>
      </div>
    </>
  );
}

/** What there is to say about the one material that all of these parts have. */
function OneMaterial({
  material,
  onDelete,
  ...chosen
}: Chosen & { material: Material; onDelete: (material: Material) => void }) {
  const own = ownMaterial(chosen.file, material);
  if (own) return <OwnOne key={own.id} {...chosen} own={own} onDelete={onDelete} />;
  return isBuiltIn(material) ? (
    <p className="text-small text-muted">
      This one can’t be changed. For another color, pick “Custom material” in the list.
    </p>
  ) : (
    <p className="text-small text-error-text">
      The material “{material}” isn’t in this file. Pick another one.
    </p>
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
  const [asked, setAsked] = useState<Material>();
  const material = useMemo(
    () => shared(parts.map(({ id }) => materialOn(file, id))) ?? null,
    [file, parts],
  );
  const onDelete = (each: Material) =>
    partsWith(file, each).length ? setAsked(each) : removeMaterial(each);
  return (
    <div className="flex flex-col gap-2 px-2.5 py-2">
      <p className="truncate font-semibold">
        {parts.length === 1 ? parts[0]?.name : `${parts.length} parts`}
      </p>
      <MaterialField {...chosen} material={material} onDelete={onDelete} />
      {asked !== undefined && ownMaterial(file, asked) && (
        <DeleteQuestion
          key={`delete ${asked}`} // Not the same as that of the material below.
          {...{ file, document }}
          material={asked}
          onClose={() => setAsked(undefined)}
        />
      )}
      {material && (
        <OneMaterial
          key={parts.map(({ id }) => id).join(" ")}
          {...chosen}
          material={material}
          onDelete={onDelete}
        />
      )}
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
  // The balls take a moment to draw, so only when someone looks.
  if (isSeen && file && document && parts.length) return <Choices {...{ file, document, parts }} />;
  if (!document) return null;
  return (
    <EmptyState title="No part selected">
      Click a part to give it a material. Hold Shift to pick more than one.
    </EmptyState>
  );
}
