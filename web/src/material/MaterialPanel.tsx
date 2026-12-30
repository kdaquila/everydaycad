import { cn } from "cn";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { EcadDocument, Material, Part } from "@/format";
import { type Picked, useSelection } from "@/model/selection";
import { EmptyState } from "@/pieces/EmptyState";
import { LabelledRow } from "@/pieces/fields";
import { Icon } from "@/pieces/Icon";
import { SliderField } from "@/pieces/SliderField";
import { useServer } from "@/server/store";
import {
  changeMaterial,
  removeMaterial,
  renameMaterial,
  separateMaterial,
  useCurrentDocument,
} from "@/state/file";
import {
  adjustMaterial,
  isBuiltIn,
  lookOf,
  materialName,
  materialOn,
  ownMaterial,
  partsAlong,
  partsWith,
  type Settings as SettingsOf,
  shadeMaterial,
} from "@/state/materials";
import { isShown, useWindow } from "@/state/window";

import { type Chosen, shared } from "./chosen";
import { MaterialField } from "./MaterialField";
import { keepTried, stopTrying, tryOut, useTrying } from "./trying";

/** The parts that have something selected on them. With only one part, there is nothing to pick. */
function chosenParts(document: EcadDocument | undefined, selected: Picked[]): Part[] {
  const parts = document?.parts ?? [];
  const ids = new Set(selected.map(({ part }) => part));
  const chosen = parts.filter(({ id }) => ids.has(id));
  return !chosen.length && parts.length === 1 ? parts : chosen;
}

function ColorField({
  name,
  saved,
  tried,
  whyNot,
  onTry,
}: {
  name: string;
  saved: string;
  /** The one that is being picked. */
  tried: string | undefined;
  /** Why it does nothing right now. */
  whyNot?: string;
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
    <div title={whyNot}>
      <LabelledRow label="Color">
        <input
          ref={input}
          type="color"
          aria-label={name}
          className="h-control w-full cursor-pointer rounded-control border border-border bg-input p-1 disabled:cursor-default disabled:opacity-40"
          value={tried ?? saved}
          disabled={Boolean(whyNot)}
          onChange={({ target }) => {
            // Esc in the color window puts back what was there.
            if (target.value === saved) stopTrying();
            else onTry(target.value);
          }}
          onBlur={keepTried} // A click beside the window comes here first.
        />
      </LabelledRow>
    </div>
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

/** Settings that few materials need. It opens by itself for one that has them. */
function Fold({
  title,
  isUsed,
  children,
}: {
  title: string;
  isUsed: boolean;
  children: ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(isUsed);
  const [wasUsed, setWasUsed] = useState(isUsed);
  if (isUsed !== wasUsed) {
    setWasUsed(isUsed);
    if (isUsed) setIsOpen(true); // And it never closes under the mouse.
  }
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={isOpen}
        className="-mx-1 flex h-control items-center gap-1 self-start rounded-control px-1 text-muted hover:text-text"
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className={cn("[&_svg]:size-3.5", !isOpen && "-rotate-90")}>
          <Icon name="down" />
        </span>
        {title}
      </button>
      {isOpen && children}
    </section>
  );
}

const NO_COAT = "There is no coat yet. Give it an amount first.";
const NO_SHEEN = "There is no sheen yet. Give it an amount first.";

/** The two sections of a material. What is being changed shows at once, and is saved when it is done. */
function Settings({ file, parts, material }: Omit<Chosen, "document"> & { material: Material }) {
  const saved = lookOf(file, material);
  const tried = useTrying(({ look }) => look);
  const look = tried ?? saved;
  const { coat, sheen } = look;
  const ids = parts.map(({ id }) => id);
  useEffect(() => stopTrying, []);
  const adjust = (settings: SettingsOf) =>
    tryOut(file, ids, (now) => adjustMaterial(now, ids, settings));
  /** Back where it was, there is nothing to save. */
  const slide = (value: number, was: number, settings: SettingsOf) =>
    value === was ? stopTrying() : adjust(settings);
  return (
    <>
      <SectionOf title="Shaded">
        <ColorField
          name="Shaded color"
          saved={saved.shaded}
          tried={tried?.shaded}
          onTry={(color) => tryOut(file, ids, (now) => shadeMaterial(now, ids, color))}
        />
        {ownMaterial(file, material)?.shaded && (
          <Button
            variant="link"
            className="justify-start px-0"
            onClick={() => changeMaterial((now) => shadeMaterial(now, ids, undefined))}
          >
            Same as Realistic
          </Button>
        )}
      </SectionOf>
      <SectionOf title="Realistic">
        <ColorField
          name="Realistic color"
          saved={saved.color}
          tried={tried?.color}
          onTry={(color) => adjust({ color })}
        />
        <SliderField
          subject={material}
          label="Roughness"
          value={look.roughness}
          onTry={(roughness) => slide(roughness, saved.roughness, { roughness })}
          onDone={keepTried}
        />
        <SliderField
          subject={material}
          label="Metallic"
          value={look.metalness}
          onTry={(metallic) => slide(metallic, saved.metalness, { metallic })}
          onDone={keepTried}
        />
        <SliderField
          subject={material}
          label="Opacity"
          value={look.opacity}
          onTry={(opacity) => slide(opacity, saved.opacity, { opacity })}
          onDone={keepTried}
        />
        <Fold title="Coat" isUsed={saved.coat.amount > 0}>
          <SliderField
            subject={material}
            label="Amount"
            name="Coat amount"
            value={coat.amount}
            onTry={(amount) => slide(amount, saved.coat.amount, { coat: { amount } })}
            onDone={keepTried}
          />
          <SliderField
            subject={material}
            label="Roughness"
            name="Coat roughness"
            value={coat.roughness}
            whyNot={coat.amount > 0 ? undefined : NO_COAT}
            onTry={(roughness) => slide(roughness, saved.coat.roughness, { coat: { roughness } })}
            onDone={keepTried}
          />
        </Fold>
        <Fold title="Sheen" isUsed={saved.sheen.amount > 0}>
          <SliderField
            subject={material}
            label="Amount"
            name="Sheen amount"
            value={sheen.amount}
            onTry={(amount) => slide(amount, saved.sheen.amount, { sheen: { amount } })}
            onDone={keepTried}
          />
          <SliderField
            subject={material}
            label="Roughness"
            name="Sheen roughness"
            value={sheen.roughness}
            whyNot={sheen.amount > 0 ? undefined : NO_SHEEN}
            onTry={(roughness) => slide(roughness, saved.sheen.roughness, { sheen: { roughness } })}
            onDone={keepTried}
          />
          <ColorField
            name="Sheen color"
            saved={saved.sheen.color}
            tried={tried?.sheen.color}
            whyNot={sheen.amount > 0 ? undefined : NO_SHEEN}
            onTry={(color) => adjust({ sheen: { color } })}
          />
        </Fold>
      </SectionOf>
    </>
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

/** The one material that all of these parts have, and what can be changed about it. */
function OneMaterial({
  material,
  onDelete,
  ...chosen
}: Chosen & { material: Material; onDelete: (material: Material) => void }) {
  const { file, parts } = chosen;
  const own = ownMaterial(file, material);
  const name = materialName(file, material);
  const ids = parts.map(({ id }) => id);
  const users = own ? partsWith(file, material) : [];
  const isLost = !own && !isBuiltIn(material);
  const along = partsAlong(file, ids);
  // Copies that go by these parts would only come along to a separate one.
  const isShared = users.length > along.length;
  return (
    <>
      {isLost ? (
        <p className="text-small text-error-text">
          The material “{material}” isn’t in this file. Pick another one.
        </p>
      ) : (
        own && <NameField material={material} name={name} />
      )}
      <Settings {...{ file, parts, material }} />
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
          Any change here makes a material of your own for{" "}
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
        // The same one goes on when a change makes a material of your own, so that a slider keeps the keyboard.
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
